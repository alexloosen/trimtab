import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { isActorId, type Actor } from '@trimtab/core';
import { parsePolicy, type Policy } from '@trimtab/policy';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export interface Config {
  databaseUrl: string;
  host: string;
  port: number;
  policyFile: string;
  /** Where the built console is; served at / if it exists. */
  consoleDir: string;
  /**
   * The human who approves and rejects in this instance. Stand-in until there is authentication
   * (phase 1b): without it, the API refuses decisions, because a decision needs a known actor.
   */
  operator: Actor | null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 4100);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error(`PORT must be a port number, got "${env.PORT}"`);
  const operatorId = env.TRIMTAB_OPERATOR?.trim() || null;
  if (operatorId !== null && !isActorId(operatorId)) {
    throw new Error(`TRIMTAB_OPERATOR must be lower case letters, digits, ".", "_" or "-", got "${operatorId}"`);
  }
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://trimtab:trimtab@localhost:5432/trimtab',
    // Loopback only until there is authentication.
    host: env.HOST ?? '127.0.0.1',
    port,
    policyFile: env.TRIMTAB_POLICY_FILE ?? `${REPO_ROOT}policies/default.yaml`,
    consoleDir: env.TRIMTAB_CONSOLE_DIR ?? `${REPO_ROOT}apps/console/dist`,
    operator: operatorId === null ? null : { type: 'human', id: operatorId },
  };
}

export async function loadPolicy(file: string): Promise<Policy> {
  return parsePolicy(await readFile(file, 'utf8'));
}
