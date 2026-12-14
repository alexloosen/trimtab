import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { createPool, migrate, migrationHistory, type Pool } from '../src/index.ts';
import { resetDatabase, testDatabaseUrl } from '../src/testing.ts';

// Needs Postgres: `npm run services:up`.
const MIGRATIONS = fileURLToPath(new URL('../migrations/', import.meta.url));
let pool: Pool;
let partial: string;

before(async () => {
  pool = createPool(testDatabaseUrl());
  partial = await mkdtemp(join(tmpdir(), 'trimtab-migrations-'));
});

after(async () => {
  await pool.end();
  await rm(partial, { recursive: true, force: true });
});

test('recovery accepts only an unbroken history known to the target build', async () => {
  await resetDatabase(pool);
  const all = await migrate(pool);
  assert.deepEqual(await migrationHistory(pool), { applied: all, pending: [] });
  await cp(join(MIGRATIONS, '001_init.sql'), join(partial, '001_init.sql'));
  await assert.rejects(migrationHistory(pool, partial), /Unknown or incomplete migration history/);
  await pool.query("DELETE FROM schema_migrations WHERE name = '002_decisions.sql'");
  await assert.rejects(migrationHistory(pool), /Unknown or incomplete migration history/);
});

test('migration 003 adopts agents that proposed actions before agents were registered', async () => {
  await resetDatabase(pool);
  for (const name of ['001_init.sql', '002_decisions.sql']) await cp(join(MIGRATIONS, name), join(partial, name));
  assert.deepEqual(await migrate(pool, partial), ['001_init.sql', '002_decisions.sql']);

  const caseId = '00000000-0000-4000-8000-000000000001';
  await pool.query(`INSERT INTO cases (id, title) VALUES ($1, 'Old case')`, [caseId]);
  for (const [i, agent] of ['intake', 'clarifier', 'intake'].entries()) {
    await pool.query(
      `INSERT INTO actions (id, case_id, agent_id, type, target, payload, reason, status)
       VALUES ($1, $2, $3, 'mail.read', '{}', '{}', 'Old action', 'proposed')`,
      [`00000000-0000-4000-8000-00000000010${i}`, caseId, agent],
    );
  }

  const applied = await migrate(pool);
  assert.equal(applied[0], '003_agents.sql', 'the remaining migrations start with 003');
  const agents = await pool.query<{ id: string; status: string; token_hash: string | null }>(
    'SELECT id, status, token_hash FROM agents ORDER BY id',
  );
  assert.deepEqual(agents.rows, [
    { id: 'clarifier', status: 'active', token_hash: null },
    { id: 'intake', status: 'active', token_hash: null },
  ]);

  await assert.rejects(
    pool.query(
      `INSERT INTO actions (id, case_id, agent_id, type, target, payload, reason, status)
       VALUES ('00000000-0000-4000-8000-000000000200', $1, 'nobody', 'mail.read', '{}', '{}', 'x', 'proposed')`,
      [caseId],
    ),
    /actions_agent_fk/,
  );
});
