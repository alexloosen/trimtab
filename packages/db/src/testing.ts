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
