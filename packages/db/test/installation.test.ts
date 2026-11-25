import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { ConflictError, ValidationError, type Actor } from '@trimtab/core';
import { createPool, Installation, listCases, openCase, schemaOf, verifyAudit, type Pool } from '../src/index.ts';
import { resetDatabase, testDatabaseUrl } from '../src/testing.ts';

// Needs Postgres: `npm run services:up`.
const CLI: Actor = { type: 'system', id: 'cli' };
let admin: Pool;
let installation: Installation;

before(() => {
  admin = createPool(testDatabaseUrl());
});

beforeEach(async () => {
  await resetDatabase(admin);
  installation = new Installation(testDatabaseUrl());
  await installation.migrate();
});

after(async () => {
  await installation.end();
  await admin.end();
});

test('a fresh installation has the default tenant, whose data stays in the public schema', async () => {
  assert.deepEqual(
    (await installation.tenants()).map((tenant) => tenant.id),
    ['default'],
  );
  assert.equal(schemaOf('default'), 'public');
  const { case: opened } = await openCase(installation.pool('default'), { title: 'Old style', openedBy: CLI });
  assert.deepEqual(
    (await listCases(admin)).map((summary) => summary.id),
    [opened.id],
    'a pool on public sees it, as single-tenant code always did',
  );
});

test('a new tenant gets a schema of its own: neither tenant sees the other, and each has its own audit chain', async () => {
  const acme = await installation.createTenant({ id: 'acme', name: 'Acme Corp', by: CLI });
  assert.deepEqual([acme.id, acme.name], ['acme', 'Acme Corp']);
  assert.deepEqual(
    (await installation.tenants()).map((tenant) => tenant.id),
    ['acme', 'default'],
  );

  await openCase(installation.pool('default'), { title: 'Default request', openedBy: CLI });
  await openCase(installation.pool('acme'), { title: 'Acme request', openedBy: CLI });
  assert.deepEqual(
    (await listCases(installation.pool('acme'))).map((summary) => summary.title),
    ['Acme request'],
  );
  assert.deepEqual(
    (await listCases(installation.pool('default'))).map((summary) => summary.title),
    ['Default request'],
  );

  // Acme's log starts with its creation; both chains verify on their own.
  const first = await installation.pool('acme').query<{ seq: string; event_type: string }>('SELECT seq, event_type FROM audit_entries ORDER BY seq LIMIT 1');
  assert.deepEqual(first.rows[0], { seq: '1', event_type: 'tenant.created' });
  for (const tenant of ['default', 'acme']) assert.equal((await verifyAudit(installation.pool(tenant))).ok, true, tenant);
});

test('migrating again brings every tenant up to date and changes nothing else', async () => {
  await installation.createTenant({ id: 'acme', name: 'Acme', by: CLI });
  assert.deepEqual(await installation.migrate(), {});
});

test('tenant ids name schemas, so they are checked; a tenant exists once', async () => {
  await assert.rejects(installation.createTenant({ id: 'Acme; DROP', name: 'x', by: CLI }), ValidationError);
  await assert.rejects(installation.createTenant({ id: 'a', name: 'Too short', by: CLI }), ValidationError);
  await installation.createTenant({ id: 'acme', name: 'Acme', by: CLI });
  await assert.rejects(installation.createTenant({ id: 'acme', name: 'Again', by: CLI }), ConflictError);
  await assert.rejects(installation.tenant('nobody'), /Tenant nobody not found/);
});
