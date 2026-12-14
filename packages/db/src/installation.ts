import { fileURLToPath } from 'node:url';
import { ConflictError, DEFAULT_TENANT_ID, isTenantId, NotFoundError, ValidationError, type Actor, type Tenant } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { migrate, migrationHistory, type MigrationHistory } from './migrate.ts';
import { createPool, withTransaction, type Pool, type PoolClient } from './pool.ts';

/** Installation-wide tables: the tenants, later the people who work in them (ADR 0021). */
export const SHARED_SCHEMA = 'trimtab';
const SHARED_MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/shared/', import.meta.url));

/** The schema that holds a tenant's data: \`public\` for the default tenant, \`tenant_<id>\` for the others. */
export function schemaOf(tenantId: string): string {
  if (tenantId === DEFAULT_TENANT_ID) return 'public';
  if (!isTenantId(tenantId)) throw new ValidationError(`"${tenantId}" is not a valid tenant id: lower case letters, digits and "_", starting with a letter`);
  return `tenant_${tenantId}`;
}

interface TenantRow {
  id: string;
  name: string;
  created_at: Date;
}

const toTenant = (row: TenantRow): Tenant => ({ id: row.id, name: row.name, createdAt: row.created_at.toISOString() });

export interface InstallationOptions {
  /** Connections per tenant pool; tenants share the database's connection limit. */
  poolSize?: number;
}

export interface BackupSnapshot {
  database: string;
  role: string;
  snapshot: string;
}

/**
 * One Trimtab installation in one database (ADR 0021): a shared schema with the tenants, and a
 * schema per tenant with everything else. Hands out one pool per tenant, whose connections work
 * in that tenant's schema only, so the stores need not know about tenants at all.
 */
export class Installation {
  readonly #connectionString: string;
  readonly #options: InstallationOptions;
  readonly #shared: Pool;
  #owner?: PoolClient;
  readonly #pools = new Map<string, Pool>();

  constructor(connectionString: string, options: InstallationOptions = {}) {
    this.#connectionString = connectionString;
    this.#options = options;
    this.#shared = createPool(connectionString, { schema: SHARED_SCHEMA, max: 2 });
  }

  /** A dedicated session owns the lock until every worker has stopped. */
  async acquireOwnership(onLost: (error: Error) => void): Promise<void> {
    if (this.#owner) throw new ConflictError('This process already owns the installation');
    const connection = await this.#shared.connect();
    try {
      const result = await connection.query<{ acquired: boolean }>(
        "SELECT pg_try_advisory_lock(hashtextextended('trimtab:active-server', 0)) AS acquired",
      );
      if (!result.rows[0]?.acquired) throw new ConflictError('Another server already owns this installation');
      this.#owner = connection;
      const lost = (error: Error) => {
        if (this.#owner !== connection) return;
        this.#owner = undefined;
        connection.release(true);
        onLost(error);
      };
      connection.once('error', lost);
      connection.once('end', () => lost(new Error('Server ownership session ended')));
    } catch (error) {
      connection.release(true);
      throw error;
    }
  }

  /** The pool for a tenant's data. It doesn't check that the tenant exists; see tenant(). */
  pool(tenantId: string): Pool {
    const schema = schemaOf(tenantId);
    let pool = this.#pools.get(schema);
    if (!pool) {
      pool = createPool(this.#connectionString, { schema, max: this.#options.poolSize });
      this.#pools.set(schema, pool);
    }
    return pool;
  }

  /**
   * Brings the shared schema and every tenant's schema up to date. Returns the migrations applied
   * per schema; a schema that was up to date is left out.
   */
  async migrate(): Promise<Record<string, string[]>> {
    const applied: Record<string, string[]> = {};
    // The shared schema must exist before a pool pinned to it can create its migrations table.
    await this.pool(DEFAULT_TENANT_ID).query(`CREATE SCHEMA IF NOT EXISTS ${SHARED_SCHEMA}`);
    const shared = await migrate(this.#shared, SHARED_MIGRATIONS_DIR);
    if (shared.length > 0) applied[SHARED_SCHEMA] = shared;
    for (const tenant of await this.tenants()) {
      const names = await migrate(this.pool(tenant.id));
      if (names.length > 0) applied[schemaOf(tenant.id)] = names;
    }
    return applied;
  }

  async tenants(): Promise<Tenant[]> {
    const result = await this.#shared.query<TenantRow>('SELECT * FROM tenants ORDER BY id');
    return result.rows.map(toTenant);
  }

  async migrationHistory(): Promise<Record<string, MigrationHistory>> {
    const history: Record<string, MigrationHistory> = {};
    history[SHARED_SCHEMA] = await migrationHistory(this.#shared, SHARED_MIGRATIONS_DIR);
    for (const { id } of await this.tenants()) history[schemaOf(id)] = await migrationHistory(this.pool(id));
    return history;
  }

  /** pg_dump must import this snapshot from the same database while its transaction stays open. */
  async withBackupSnapshot<T>(dump: (source: BackupSnapshot) => Promise<T>): Promise<T> {
    if (!this.#owner) throw new ConflictError('Backup needs exclusive installation ownership');
    return withTransaction(this.#shared, async client => {
      const { rows } = await client.query<BackupSnapshot>(
        'SELECT current_database() AS database, current_user AS role, pg_export_snapshot() AS snapshot',
      );
      const source = rows[0];
      if (!source) throw new ConflictError('Could not export a database snapshot');
      return dump(source);
    });
  }

  async tenant(id: string): Promise<Tenant> {
    const result = await this.#shared.query<TenantRow>('SELECT * FROM tenants WHERE id = $1', [id]);
    if (!result.rows[0]) throw new NotFoundError('Tenant', id);
    return toTenant(result.rows[0]);
  }

  /**
   * Adds a tenant: its schema with every migration, then its entry in the shared schema. The
   * tenant's own audit log starts with `tenant.created`. Run migrate() first.
   */
  async createTenant(input: { id: string; name: string; by: Actor }): Promise<Tenant> {
    const schema = schemaOf(input.id);
    const name = input.name.trim();
    if (!name) throw new ValidationError('A tenant needs a name');
    if ((await this.tenants()).some((tenant) => tenant.id === input.id)) throw new ConflictError(`Tenant ${input.id} exists already`);
    // The schema name was checked by schemaOf(); CREATE SCHEMA takes no parameters.
    await this.pool(DEFAULT_TENANT_ID).query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
    const pool = this.pool(input.id);
    await migrate(pool);
    const tenant = await withTransaction(this.#shared, async (client) => {
      const inserted = await client.query<TenantRow>('INSERT INTO tenants (id, name) VALUES ($1, $2) RETURNING *', [input.id, name]);
      return toTenant(inserted.rows[0]!);
    });
    await withTransaction(pool, (client) =>
      appendAudit(client, { actor: input.by, eventType: 'tenant.created', subject: { type: 'tenant', id: tenant.id }, payload: { name } }),
    );
    return tenant;
  }

  /** Offline maintenance. A failure in any tenant rolls back the entire key rotation. */
  async rotateSettings(transform: (tenant: string, key: string, encrypted: Buffer) => Buffer): Promise<number> {
    if (!this.#owner) throw new ConflictError('Rotation needs exclusive installation ownership');
    const tenants = await this.tenants();
    return withTransaction(this.#shared, async client => {
      let count = 0;
      for (const tenant of tenants) {
        const schema = schemaOf(tenant.id);
        await client.query(`SET LOCAL search_path TO "${schema}"`);
        await client.query('LOCK TABLE settings IN SHARE ROW EXCLUSIVE MODE');
        const secrets = await client.query<{ key: string; encrypted: Buffer }>('SELECT key, encrypted FROM settings WHERE encrypted IS NOT NULL');
        for (const row of secrets.rows) {
          const value = transform(tenant.id, row.key, row.encrypted);
          await client.query('UPDATE settings SET encrypted = $2 WHERE key = $1', [row.key, value]);
          count++;
        }
        await appendAudit(client, {
          actor: { type: 'system', id: 'cli' }, eventType: 'settings.key_rotated',
          subject: { type: 'tenant', id: tenant.id }, payload: { count: secrets.rows.length },
        });
      }
      return count;
    });
  }

  async end(): Promise<void> {
    const owner = this.#owner;
    this.#owner = undefined;
    owner?.release(true);
    await Promise.all([this.#shared.end(), ...[...this.#pools.values()].map((pool) => pool.end())]);
  }
}
