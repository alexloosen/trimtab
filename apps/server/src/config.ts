import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parsePolicy, type Policy } from '@trimtab/policy';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  policyFile: string;
  /** Where the built console is; served at / if it exists. */
  consoleDir: string;
  /** Send the session cookie only over HTTPS. Must be on whenever the server is reachable beyond localhost. */
  secureCookies: boolean;
  sessionHours: number;
  /** Where audit anchors are appended. Should live on a different disk or share than the database. */
  anchorFile: string;
  anchorMinutes: number;
}

function positiveNumber(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name} must be a positive number, got "${value}"`);
  return parsed;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = positiveNumber('PORT', env.PORT, 4100);
  if (!Number.isInteger(port) || port > 65535) throw new Error(`PORT must be a port number, got "${env.PORT}"`);
  if (env.TRIMTAB_OPERATOR) {
    throw new Error('TRIMTAB_OPERATOR is no longer used: people log in now. Remove it and create users with "trimtab user add".');
  }
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://trimtab:trimtab@localhost:5432/trimtab',
    host: env.HOST ?? '127.0.0.1',
    port,
    policyFile: env.TRIMTAB_POLICY_FILE ?? `${REPO_ROOT}policies/default.yaml`,
    consoleDir: env.TRIMTAB_CONSOLE_DIR ?? `${REPO_ROOT}apps/console/dist`,
    secureCookies: env.TRIMTAB_SECURE_COOKIES === 'true',
    sessionHours: positiveNumber('TRIMTAB_SESSION_HOURS', env.TRIMTAB_SESSION_HOURS, 12),
    anchorFile: env.TRIMTAB_ANCHOR_FILE ?? `${REPO_ROOT}data/audit-anchors.jsonl`,
    anchorMinutes: positiveNumber('TRIMTAB_ANCHOR_MINUTES', env.TRIMTAB_ANCHOR_MINUTES, 15),
  };
}

export async function loadPolicy(file: string): Promise<Policy> {
  return parsePolicy(await readFile(file, 'utf8'));
}
