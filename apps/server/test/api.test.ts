import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Action, AuditEntry, Case } from '@trimtab/core';
import { createPool, migrate, type Pool } from '@trimtab/db';
import { resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';

// Needs Postgres: `npm run db:up` (uses the trimtab_test database, see .env.example).
let pool: Pool;
let app: FastifyInstance;

before(async () => {
  pool = createPool(testDatabaseUrl());
  app = buildApp({ pool });
});

beforeEach(async () => {
  await resetDatabase(pool);
  await migrate(pool);
});

after(async () => {
  await app.close();
  await pool.end();
});

async function openCase(title = 'Customer wants a CSV export'): Promise<Case> {
  const res = await app.inject({ method: 'POST', url: '/cases', payload: { title, source: 'mail' } });
  assert.equal(res.statusCode, 201, res.body);
  return res.json<Case>();
}

function actionBody(caseId: string, overrides: Record<string, unknown> = {}) {
  return {
    caseId,
    agentId: 'clarifier',
    type: 'mail.send',
    target: { to: 'customer@example.com' },
    payload: { subject: 'A question about your request', body: 'Which columns do you need?' },
    reason: 'The request does not say which data should be exported.',
    compensation: null,
    ...overrides,
  };
}

async function auditEntries(): Promise<AuditEntry[]> {
  const res = await app.inject({ method: 'GET', url: '/audit?limit=1000' });
  assert.equal(res.statusCode, 200);
  return res.json<{ entries: AuditEntry[] }>().entries;
}

async function verify() {
  const res = await app.inject({ method: 'GET', url: '/audit/verify' });
  assert.equal(res.statusCode, 200);
  return res.json<{ ok: boolean; checked: number; seq?: number; reason?: string }>();
}

test('health', async () => {
  const res = await app.inject({ method: 'GET', url: '/health' });
  assert.deepEqual(res.json(), { ok: true });
});

test('a proposed action is stored, logged and the chain verifies', async () => {
  const opened = await openCase();
  const res = await app.inject({ method: 'POST', url: '/actions', payload: actionBody(opened.id) });
  assert.equal(res.statusCode, 201, res.body);
  const action = res.json<Action>();
  assert.equal(action.status, 'proposed');
  assert.equal(action.riskTier, null);

  const fetched = await app.inject({ method: 'GET', url: `/actions/${action.id}` });
  assert.deepEqual(fetched.json(), action);

  const listed = await app.inject({ method: 'GET', url: `/cases/${opened.id}/actions` });
  assert.deepEqual(listed.json(), [action]);

  const entries = await auditEntries();
  assert.deepEqual(
    entries.map((e) => [e.seq, e.eventType, e.actor.type, e.actor.id, e.subject.id]),
    [
      [1, 'case.opened', 'system', 'api', opened.id],
      [2, 'action.proposed', 'agent', 'clarifier', action.id],
    ],
  );
  assert.equal(entries[1]?.prevHash, entries[0]?.hash);
  assert.equal(entries[1]?.payload.reason, actionBody(opened.id).reason);

  assert.deepEqual(await verify(), {
    ok: true,
    checked: 2,
    lastSeq: 2,
    lastHash: entries[1]?.hash,
  });
});

test('the audit log can be filtered by case and paged', async () => {
  const first = await openCase('A');
  const second = await openCase('B');
  await app.inject({ method: 'POST', url: '/actions', payload: actionBody(first.id) });

  const byCase = await app.inject({ method: 'GET', url: `/audit?caseId=${first.id}` });
  assert.deepEqual(
    byCase.json<{ entries: AuditEntry[] }>().entries.map((e) => e.eventType),
    ['case.opened', 'action.proposed'],
  );

  const page = await app.inject({ method: 'GET', url: '/audit?afterSeq=1&limit=1' });
  const body = page.json<{ entries: AuditEntry[]; nextAfterSeq: number }>();
  assert.deepEqual(body.entries.map((e) => e.subject.id), [second.id]);
  assert.equal(body.nextAfterSeq, 2);
});

test('an action for an unknown case is rejected and leaves no audit entry', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/actions',
    payload: actionBody('00000000-0000-4000-8000-000000000000'),
  });
  assert.equal(res.statusCode, 404);
  assert.deepEqual(await auditEntries(), []);
});

test('invalid action bodies are rejected', async () => {
  const opened = await openCase();
  const invalid = [
    actionBody(opened.id, { type: 'send' }),
    actionBody(opened.id, { agentId: 'Bad Agent' }),
    actionBody(opened.id, { reason: '' }),
    actionBody(opened.id, { payload: 'not an object' }),
    actionBody(opened.id, { unexpected: true }),
    actionBody('not-a-uuid'),
  ];
  for (const payload of invalid) {
    const res = await app.inject({ method: 'POST', url: '/actions', payload });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  assert.equal((await auditEntries()).length, 1);
});

test('the database refuses to change or delete audit entries', async () => {
  await openCase();
  await assert.rejects(pool.query(`UPDATE audit_entries SET payload = '{}'`), /append-only: UPDATE/);
  await assert.rejects(pool.query('DELETE FROM audit_entries'), /append-only: DELETE/);
  await assert.rejects(pool.query('TRUNCATE audit_entries'), /append-only: TRUNCATE/);
});

test('a change made around the trigger is detected by verify', async () => {
  const opened = await openCase();
  await app.inject({ method: 'POST', url: '/actions', payload: actionBody(opened.id) });
  await app.inject({ method: 'POST', url: '/actions', payload: actionBody(opened.id) });

  await pool.query('ALTER TABLE audit_entries DISABLE TRIGGER audit_entries_no_update_delete');
  await pool.query(`UPDATE audit_entries SET payload = jsonb_set(payload, '{reason}', '"harmless"') WHERE seq = 2`);
  await pool.query('ALTER TABLE audit_entries ENABLE TRIGGER audit_entries_no_update_delete');

  assert.deepEqual(await verify(), { ok: false, checked: 1, seq: 2, reason: 'content does not match its hash' });
});

test('parallel proposals still form one unbroken chain', async () => {
  const opened = await openCase();
  const count = 25;
  const responses = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      app.inject({ method: 'POST', url: '/actions', payload: actionBody(opened.id, { payload: { n: i } }) }),
    ),
  );
  assert.ok(responses.every((res) => res.statusCode === 201));

  const entries = await auditEntries();
  assert.deepEqual(
    entries.map((e) => e.seq),
    Array.from({ length: count + 1 }, (_, i) => i + 1),
  );
  const result = await verify();
  assert.equal(result.ok, true);
  assert.equal(result.checked, count + 1);
});
