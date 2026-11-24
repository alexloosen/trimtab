import type { Pool } from './pool.ts';

export const DEFAULT_TEST_DATABASE_URL = 'postgres://trimtab:trimtab@localhost:5432/trimtab_test';

export function testDatabaseUrl(): string {
  return process.env.DATABASE_URL_TEST ?? DEFAULT_TEST_DATABASE_URL;
}

/** Drops every table. Refuses unless the connected database name ends in `_test`. */
export async function resetDatabase(pool: Pool): Promise<void> {
  const result = await pool.query<{ name: string }>('SELECT current_database() AS name');
  const name = result.rows[0]?.name ?? '';
  if (!name.endsWith('_test')) {
    throw new Error(`Refusing to reset database "${name}": only databases ending in _test can be reset`);
  }
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
}
