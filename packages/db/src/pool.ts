import pg from 'pg';

export type Pool = pg.Pool;
export type PoolClient = pg.PoolClient;

export interface PoolOptions {
  /**
   * The Postgres schema the pool's connections work in (ADR 0021): every unqualified table name
   * resolves there, so a tenant's pool can't reach another tenant's tables. Default: `public`.
   */
  schema?: string;
  /** Most connections the pool opens at once. */
  max?: number;
}

const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;

export function createPool(connectionString: string, options: PoolOptions = {}): Pool {
  if (options.schema !== undefined && !SCHEMA_NAME.test(options.schema)) throw new Error(`Not a schema name: ${options.schema}`);
  return new pg.Pool({
    connectionString,
    max: options.max,
    // Set by the server for each new connection, before any query runs on it.
    options: options.schema ? `-c search_path=${options.schema}` : undefined,
  });
}

/** Runs fn inside BEGIN/COMMIT on one connection and rolls back if it throws. */
export async function withTransaction<T>(pool: Pool, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      broken = rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError));
    }
    throw error;
  } finally {
    // A connection whose rollback failed is in an unknown state: drop it instead of reusing it.
    client.release(broken);
  }
}
