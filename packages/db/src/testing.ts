import { wipeDatabase } from './admin.ts';
import type { Pool } from './pool.ts';

export const DEFAULT_TEST_DATABASE_URL = 'postgres://trimtab:trimtab@localhost:5432/trimtab_test';

export function testDatabaseUrl(): string {
  return process.env.DATABASE_URL_TEST ?? DEFAULT_TEST_DATABASE_URL;
}

/** Drops every table. Refuses unless the connected database name ends in `_test`. */
export function resetDatabase(pool: Pool): Promise<void> {
  return wipeDatabase(pool, '_test');
}

export async function expireChatLinks(pool: Pool): Promise<void> {
  await pool.query("UPDATE chat_link_challenges SET expires_at = now() - interval '1 minute'");
}

/** Leave a claim in the crash window without waiting for the worker timeout. */
export async function ageExecution(pool: Pool, actionId: string): Promise<void> {
  await pool.query("UPDATE actions SET execution_started_at = now() - interval '1 hour' WHERE id = $1 AND status = 'executing'", [actionId]);
}

export async function makeFollowupsDue(pool: Pool): Promise<void> {
  await pool.query('UPDATE action_followups SET retry_at = now()');
}

/** Fail the final write after a connector has returned, leaving the original claim intact. */
export async function simulateCompletionOutage(pool: Pool, unavailable: boolean): Promise<void> {
  await pool.query(unavailable
    ? "ALTER TABLE actions ADD CONSTRAINT simulate_storage_outage CHECK (status <> 'executed') NOT VALID"
    : 'ALTER TABLE actions DROP CONSTRAINT simulate_storage_outage');
}

export async function simulateArtifactOutage(pool: Pool, unavailable: boolean): Promise<void> {
  await pool.query(unavailable
    ? 'ALTER TABLE case_artifacts ADD CONSTRAINT simulated_artifact_outage CHECK (false) NOT VALID'
    : 'ALTER TABLE case_artifacts DROP CONSTRAINT simulated_artifact_outage');
}

/** Search synthetic rows for forbidden markers. Return only table names to test diagnostics. */
export async function tablesWithText(pool: Pool, markers: readonly string[]): Promise<string[]> {
  const result = await pool.query<{ name: string }>(
    'SELECT quote_ident(tablename) AS name FROM pg_tables WHERE schemaname = current_schema() ORDER BY tablename',
  );
  const matches: string[] = [];
  for (const { name } of result.rows) {
    const found = await pool.query(
      `SELECT 1 FROM ${name} t WHERE EXISTS (SELECT FROM unnest($1::text[]) marker WHERE strpos(to_jsonb(t)::text, marker) > 0) LIMIT 1`,
      [markers],
    );
    if (found.rowCount) matches.push(name);
  }
  return matches;
}
