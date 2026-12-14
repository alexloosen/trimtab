import { readdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { ConflictError } from '@trimtab/core';
import { withTransaction, type Pool } from './pool.ts';

const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));
const MIGRATION_LOCK_KEY = 0x5454_4d49; // "TTMI"

async function migrationFiles(dir: string) {
  return (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort();
}

export interface MigrationHistory {
  applied: string[];
  pending: string[];
}

/** Recovery can advance a known earlier schema. A gap or a newer schema needs investigation. */
export async function migrationHistory(pool: Pool, dir: string = MIGRATIONS_DIR): Promise<MigrationHistory> {
  const files = await migrationFiles(dir);
  const rows = await pool.query<{ name: string }>('SELECT name FROM schema_migrations');
  const applied = rows.rows.map(row => row.name).sort();
  if (!applied.length || applied.some((name, index) => name !== files[index])) {
    throw new ConflictError('Unknown or incomplete migration history. Check the source and recovery builds.');
  }
  return { applied, pending: files.slice(applied.length) };
}

/** Applies every migrations/*.sql not applied yet, in name order, in one transaction. Returns the names applied. */
export async function migrate(pool: Pool, dir: string = MIGRATIONS_DIR): Promise<string[]> {
  const files = await migrationFiles(dir);
  return withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        name        text PRIMARY KEY,
        applied_at  timestamptz NOT NULL DEFAULT now()
      )`);
    const done = await client.query<{ name: string }>('SELECT name FROM schema_migrations');
    const applied = new Set(done.rows.map((row) => row.name));
    const newlyApplied: string[] = [];
    for (const name of files) {
      if (applied.has(name)) continue;
      await client.query(await readFile(`${dir}/${name}`, 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]);
      newlyApplied.push(name);
    }
    return newlyApplied;
  });
}
