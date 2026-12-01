import { readFile } from 'node:fs/promises';
import { AGENT_RUNTIMES, DEFAULT_TENANT_ID, RUNTIME_API_KEYS } from '@trimtab/core';
import { listSettings, type Pool } from '@trimtab/db';
import { parse } from 'yaml';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, RUNTIME_KEY_FALLBACKS, type Config } from './config.ts';
import { readRoleFiles } from './runner/roles.ts';
import type { SettingsBaseline, SettingsOptions } from './services/index.ts';
import { isSecretKey, SETTINGS } from './settings/catalog.ts';
import type { SecretBox } from './settings/secret-box.ts';
import { storedConfiguration, type StoredConfiguration } from './settings/stored.ts';
import { environmentWith, loadTenantConfig, tenantsDirOf, variablesEnvWith } from './tenant-config.ts';
import { setUpTenant, type TenantSetup } from './tenant-setup.ts';

/** A tenant's configuration and what it works with. */
export interface AssembledTenant {
  config: Config;
  setup: TenantSetup;
}

/** What a tenant set in the console (ADR 0031), secrets decrypted with the installation's key. */
export async function readStoredConfiguration(pool: Pool, tenantId: string, box: SecretBox | null): Promise<StoredConfiguration> {
  const rows = await listSettings(pool).catch((error: unknown) => {
    throw new Error(`Could not read the settings of ${tenantId}; run npm run db:migrate (${error instanceof Error ? error.message : String(error)})`);
  });
  return storedConfiguration(rows, box, tenantId);
}

/**
 * Builds a tenant as the server does at startup: the default tenant from the environment, others
 * from their file, and what was set in the console over either (ADRs 0023, 0031). Null for a tenant
 * other than the default one with neither: it runs simulated.
 */
export async function assembleTenant(tenantId: string, env: NodeJS.ProcessEnv, stored: StoredConfiguration): Promise<AssembledTenant | null> {
  if (tenantId === DEFAULT_TENANT_ID) {
    const withStored = environmentWith(env, stored);
    const config = loadConfig(withStored);
    return { config, setup: await setUpTenant(config, variablesEnvWith(env, stored), stored.documents, { allowHostAuth: true }) };
  }
  const config = await loadTenantConfig(tenantId, env, tenantsDirOf(env), stored);
  if (!config) return null;
  return { config, setup: await setUpTenant(config, variablesEnvWith(env, stored), stored.documents, { allowHostAuth: false }) };
}

async function fileText(file: string | null): Promise<{ file: string; text: string } | null> {
  return file && existsSync(file) ? { file, text: await readFile(file, 'utf8') } : null;
}

/** What the tenant's settings say without the console: the environment, or the tenant's file. */
async function baseSettings(tenantId: string, env: NodeJS.ProcessEnv): Promise<{ settings: Record<string, string>; secretsSet: string[] }> {
  if (tenantId === DEFAULT_TENANT_ID) {
    const settings: Record<string, string> = {};
    const secretsSet: string[] = [];
    for (const { key } of SETTINGS) {
      const value = env[key];
      if (value === undefined || value === '') continue;
      if (isSecretKey(key)) secretsSet.push(key);
      else settings[key] = value;
    }
    // Also surface provider fallback env vars (ANTHROPIC_API_KEY, OPENAI_API_KEY, GEMINI_API_KEY, etc.).
    for (const runtime of AGENT_RUNTIMES) {
      const key = RUNTIME_API_KEYS[runtime].setting;
      if (!secretsSet.includes(key) && RUNTIME_KEY_FALLBACKS[runtime].some((name) => Boolean(env[name]?.trim()))) {
        secretsSet.push(key);
      }
    }
    return { settings, secretsSet };
  }
  const file = join(tenantsDirOf(env), `${tenantId}.yaml`);
  if (!existsSync(file)) return { settings: {}, secretsSet: [] };
  const doc: unknown = parse(await readFile(file, 'utf8')) ?? {};
  const entries = Object.entries(doc as Record<string, unknown>).map(([key, value]) => [key, String(value)] as const);
  return {
    settings: Object.fromEntries(entries.filter(([key]) => !isSecretKey(key))),
    secretsSet: entries.filter(([key]) => isSecretKey(key)).map(([key]) => key),
  };
}

/**
 * How the settings page compares and checks a tenant's console settings: against what the
 * environment or its file says, and by assembling the tenant as the next start would.
 */
export async function settingsOptionsFor(
  tenantId: string,
  env: NodeJS.ProcessEnv,
  box: SecretBox | null,
  assembled: AssembledTenant | null,
): Promise<Omit<SettingsOptions, 'tenantId'>> {
  const base = await baseSettings(tenantId, env);
  const config = assembled?.config ?? null;
  const rolesDir = config?.rolesDir ?? loadConfig({}).rolesDir;
  const baseline: SettingsBaseline = {
    settings: base.settings,
    secretsSet: base.secretsSet,
    n8n: await fileText(config?.n8nFile ?? null),
    pipeline: await fileText(config?.pipelineFile ?? null),
    roles: await readRoleFiles(rolesDir),
  };
  return {
    box,
    baseline,
    startedAt: new Date(),
    // The server sets it if a supervisor started it.
    restart: null,
    validate: async (stored) => {
      const next = await assembleTenant(tenantId, env, stored);
      next?.setup.close();
    },
  };
}
