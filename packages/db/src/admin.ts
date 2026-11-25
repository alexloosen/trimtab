import pg from 'pg';
import type { Pool } from './pool.ts';

const INVALID_CATALOG_NAME = '3D000';
const DATABASE_NAME = /^[a-z0-9_]+$/;

/** Creates the database a URL names if it doesn't exist yet, e.g. the demo database on an existing volume. */
export async function ensureDatabase(connectionString: string): Promise<'created' | 'exists'> {
  const probe = new pg.Client({ connectionString });
  try {
    await probe.connect();
    return 'exists';
  } catch (error) {
    if ((error as { code?: string }).code !== INVALID_CATALOG_NAME) throw error;
  } finally {
    await probe.end().catch(() => undefined);
  }
  const url = new URL(connectionString);
  const name = decodeURIComponent(url.pathname.slice(1));
  // CREATE DATABASE takes no parameters, so the name is checked instead.
  if (!DATABASE_NAME.test(name)) throw new Error(`Won't create a database named "${name}": use lower case letters, digits and _`);
  url.pathname = '/postgres';
  const admin = new pg.Client({ connectionString: url.toString() });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE ${name}`);
  } finally {
    await admin.end();
  }
  return 'created';
}

/**
 * Drops every table, for databases that exist to be thrown away. Refuses unless the database's name
 * ends in the given suffix (`_test`, `_demo`), so it can't hit real data by a wrong URL.
 */
export async function wipeDatabase(pool: Pool, requiredSuffix: '_test' | '_demo'): Promise<void> {
  const result = await pool.query<{ name: string }>('SELECT current_database() AS name');
  const name = result.rows[0]?.name ?? '';
  if (!name.endsWith(requiredSuffix)) {
    throw new Error(`Refusing to reset database "${name}": only databases ending in ${requiredSuffix} can be reset`);
  }
  // Every tenant's schema and the shared one too (ADR 0021); their names come from the catalog.
  const schemas = await pool.query<{ name: string }>(
    "SELECT nspname AS name FROM pg_namespace WHERE nspname = 'trimtab' OR nspname LIKE 'tenant\\_%'",
  );
  for (const { name: schema } of schemas.rows) await pool.query(`DROP SCHEMA "${schema}" CASCADE`);
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
}
