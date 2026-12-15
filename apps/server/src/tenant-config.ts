import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parse } from 'yaml';
import { DEFAULT_TENANT_ID } from '@trimtab/core';
import { loadConfig, type Config } from './config.ts';
import { isEmpty, NOTHING_STORED, type StoredConfiguration } from './settings/stored.ts';

/**
 * Settings that belong to the installation and are the same for every tenant: where the database
 * and the server are, cookies, anchoring, the console. A tenant's file may not set them.
 */
const INSTALLATION_SETTINGS = [
  'DATABASE_URL',
  'HOST',
  'PORT',
  'TRIMTAB_CONSOLE_DIR',
  'TRIMTAB_SECURE_COOKIES',
  'TRIMTAB_SESSION_HOURS',
  'TRIMTAB_ANCHOR_FILE',
  'TRIMTAB_ANCHOR_MINUTES',
  'TRIMTAB_SETUP_CODE_FILE',
  'TRIMTAB_PUBLIC_URL',
  'TRIMTAB_PASSWORD_HASH_COST',
  'TRIMTAB_SECRET_KEY_FILE',
  'TRIMTAB_REQUIRE_SETTINGS_KEY',
  'TRIMTAB_SANDBOX_DOCKER',
  'TRIMTAB_REQUIRE_ISOLATION',
  'TRIMTAB_ISOLATED_IMAGE',
  'TRIMTAB_ISOLATED_NETWORK',
  'TRIMTAB_ISOLATED_MODEL_URL',
  'TRIMTAB_PROTECTED_MERGES',
  'TRIMTAB_REQUIRED_REAL_ACTIONS',
] as const;

/** Settings a tenant has of its own (ADR 0023): its policy, mailbox, GitHub, runner and pipeline. */
const TENANT_SETTINGS = new Set([
  'TRIMTAB_POLICY_FILE',
  'TRIMTAB_IMAP_ENABLED',
  'TRIMTAB_IMAP_HOST',
  'TRIMTAB_IMAP_PORT',
  'TRIMTAB_IMAP_SECURE',
  'TRIMTAB_IMAP_USER',
  'TRIMTAB_IMAP_PASSWORD',
  'TRIMTAB_IMAP_MAILBOX',
  'TRIMTAB_IMAP_DRAFTS_MAILBOX',
  'TRIMTAB_MAIL_POLL_SECONDS',
  'TRIMTAB_MAIL_CASES',
  'TRIMTAB_SMTP_ENABLED',
  'TRIMTAB_SMTP_HOST',
  'TRIMTAB_SMTP_PORT',
  'TRIMTAB_SMTP_SECURE',
  'TRIMTAB_SMTP_USER',
  'TRIMTAB_SMTP_PASSWORD',
  'TRIMTAB_SIMULATE_MAIL',
  'TRIMTAB_MAIL_FROM',
  'TRIMTAB_GITHUB_ENABLED',
  'TRIMTAB_GITHUB_TOKEN',
  'TRIMTAB_GITHUB_REPOS',
  'TRIMTAB_GITHUB_API_URL',
  'TRIMTAB_GITHUB_GIT_URL',
  'TRIMTAB_GITHUB_POLL_SECONDS',
  'TRIMTAB_GITHUB_ISSUES',
  'TRIMTAB_GITHUB_ISSUE_LABELS',
  'TRIMTAB_WORKSPACE_DIR',
  'TRIMTAB_RUNNER',
  'TRIMTAB_CLAUDE_COMMAND',
  'TRIMTAB_CLAUDE_COMMAND_ARGS',
  'TRIMTAB_CODEX_COMMAND',
  'TRIMTAB_CODEX_COMMAND_ARGS',
  'TRIMTAB_GEMINI_COMMAND',
  'TRIMTAB_GEMINI_COMMAND_ARGS',
  'TRIMTAB_ANTHROPIC_API_KEY',
  'TRIMTAB_OPENAI_API_KEY',
  'TRIMTAB_GEMINI_API_KEY',
  'TRIMTAB_RUN_MAX_USD',
  'TRIMTAB_RUN_TIMEOUT_MINUTES',
  'TRIMTAB_RUN_CONCURRENCY',
  'TRIMTAB_SANDBOX_ENABLED',
  'TRIMTAB_SANDBOX_IMAGE',
  'TRIMTAB_SANDBOX_CPUS',
  'TRIMTAB_SANDBOX_MEMORY',
  'TRIMTAB_SANDBOX_PIDS',
  'TRIMTAB_SANDBOX_NETWORK',
  'TRIMTAB_SANDBOX_MCP_HOST',
  'TRIMTAB_PIPELINE',
  'TRIMTAB_PIPELINE_FILE',
  'TRIMTAB_ROLES_DIR',
  'TRIMTAB_RUNS_DIR',
  'TRIMTAB_N8N_ENABLED',
  'TRIMTAB_N8N_FILE',
  'TRIMTAB_N8N_SECRET',
  'TRIMTAB_N8N_TOKEN',
  'TRIMTAB_N8N_DISCOVERY_URL',
  'TRIMTAB_N8N_DISCOVERY_API_KEY',
  'TRIMTAB_POLICY_DIRECT_ACTIVATE',
  'TRIMTAB_SLACK_WEBHOOK_URL',
  'TRIMTAB_SLACK_SIGNING_SECRET',
  'TRIMTAB_TEAMS_WEBHOOK_URL',
  'TRIMTAB_TEAMS_SIGNING_SECRET',
  'TRIMTAB_SHADOW_MODE',
  'TRIMTAB_SHADOW_MATCH',
]);

/**
 * The environment with what was set in the console over it (ADR 0031): only tenant settings,
 * never `var:*` variables (those only resolve `${VAR}` references in YAML files, so `var:HOST` or
 * `var:PORT` cannot override installation settings).
 */
export function environmentWith(env: NodeJS.ProcessEnv, stored: StoredConfiguration): NodeJS.ProcessEnv {
  return { ...env, ...stored.settings };
}

/** The variable lookup environment for `${VAR}` references in YAML files: host env plus console `var:*`. */
export function variablesEnvWith(env: NodeJS.ProcessEnv, stored: StoredConfiguration): NodeJS.ProcessEnv {
  return { ...env, ...stored.variables };
}

/** Whether a tenant may set this in its file or the console: the settings it has of its own. */
export function isTenantSetting(name: string): boolean {
  return TENANT_SETTINGS.has(name);
}

/** Settings that hold secrets: only references to environment variables, never values. */
const SECRET = /_(PASSWORD|TOKEN|API_KEY|SECRET)$/;
const REFERENCE = /^\$\{([A-Z_][A-Z0-9_]*)\}$/;

/** Where tenants' configuration files are: `<dir>/<tenant>.yaml`. */
export function tenantsDirOf(env: NodeJS.ProcessEnv): string {
  return env.TRIMTAB_TENANTS_DIR ?? 'tenants';
}

/**
 * A tenant's configuration from `<dir>/<tenant>.yaml`, or null if it has no file; it then runs
 * simulated (ADR 0022). The file uses the names of the environment settings for what a tenant has
 * of its own; installation settings come from the environment, and nothing tenant-specific is
 * inherited from it. Secrets are written as `${VARIABLE}` and read from the environment.
 */
export async function loadTenantConfig(
  tenantId: string,
  env: NodeJS.ProcessEnv,
  dir = tenantsDirOf(env),
  stored: StoredConfiguration = NOTHING_STORED,
): Promise<Config | null> {
  const file = join(dir, `${tenantId}.yaml`);
  const hasFile = existsSync(file);
  if (!hasFile && isEmpty(stored)) return null;
  const doc: unknown = hasFile ? (parse(await readFile(file, 'utf8')) ?? {}) : {};
  // Variables set in the console resolve references like those from the environment.
  const resolving = { ...env, ...stored.variables };
  if (typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${file} must be a mapping of settings`);
  const tenantEnv: NodeJS.ProcessEnv = {
    // Kept apart per tenant unless the file says otherwise.
    TRIMTAB_WORKSPACE_DIR: join('data', 'tenants', tenantId, 'workspaces'),
    TRIMTAB_RUNS_DIR: join('data', 'tenants', tenantId, 'runs'),
    // A tenant's pipeline starts only if its file or console asks for it.
    TRIMTAB_PIPELINE: 'off',
  };
  // Inherit host runtime executable paths (operator-controlled) so non-default tenants can run installed CLIs.
  for (const name of [
    ...INSTALLATION_SETTINGS,
    'TRIMTAB_CLAUDE_COMMAND',
    'TRIMTAB_CLAUDE_COMMAND_ARGS',
    'TRIMTAB_CODEX_COMMAND',
    'TRIMTAB_CODEX_COMMAND_ARGS',
    'TRIMTAB_GEMINI_COMMAND',
    'TRIMTAB_GEMINI_COMMAND_ARGS',
  ]) {
    if (env[name] !== undefined) tenantEnv[name] = env[name];
  }
  for (const [name, raw] of Object.entries(doc as Record<string, unknown>)) {
    if (!TENANT_SETTINGS.has(name)) {
      const why = (INSTALLATION_SETTINGS as readonly string[]).includes(name) ? 'is the same for every tenant' : 'is not a tenant setting';
      throw new Error(`${file}: ${name} ${why}`);
    }
    if (typeof raw !== 'string' && typeof raw !== 'number' && typeof raw !== 'boolean') throw new Error(`${file}: ${name} must be a single value`);
    // If the console already overrides this key, don't fail on an unset `${VAR}` reference in the file.
    if (stored.settings[name] !== undefined) continue;
    tenantEnv[name] = resolveValue(file, name, String(raw), resolving);
  }
  // What was set in the console goes over the file (ADR 0031).
  Object.assign(tenantEnv, stored.settings);
  return loadConfig(tenantEnv);
}

function resolveValue(file: string, name: string, value: string, env: NodeJS.ProcessEnv): string {
  const reference = REFERENCE.exec(value);
  if (SECRET.test(name) && !reference) throw new Error(`${file}: ${name} is a secret; write it as \${VARIABLE} and set that variable instead`);
  if (!reference) return value;
  const resolved = env[reference[1]!];
  if (resolved === undefined || resolved === '') throw new Error(`${file}: ${name} refers to ${reference[1]}, which is not set`);
  return resolved;
}

/**
 * The configuration a tenant works with: the environment for the default tenant, its file for
 * the others, and only the installation settings for a tenant without a file (it runs simulated).
 */
export async function configForTenant(tenantId: string, env: NodeJS.ProcessEnv, dir = tenantsDirOf(env), stored: StoredConfiguration = NOTHING_STORED): Promise<Config> {
  if (tenantId === DEFAULT_TENANT_ID) return loadConfig(environmentWith(env, stored));
  const configured = await loadTenantConfig(tenantId, env, dir, stored);
  if (configured) return configured;
  const installationOnly: NodeJS.ProcessEnv = { TRIMTAB_PIPELINE: 'off' };
  for (const name of INSTALLATION_SETTINGS) if (env[name] !== undefined) installationOnly[name] = env[name];
  return loadConfig(installationOnly);
}
