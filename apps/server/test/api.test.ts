import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import type { Action, AuditEntry, Case, CaseSummary } from '@trimtab/core';
import { createPool, migrate, type Pool } from '@trimtab/db';
import { resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
import type { Policy } from '@trimtab/policy';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig, loadPolicy } from '../src/config.ts';
import { seedDemo } from '../src/demo.ts';
import { createServices } from '../src/services/index.ts';

// Needs Postgres: `npm run db:up` (uses the trimtab_test database, see .env.example).
const OPERATOR = { type: 'human', id: 'test-operator' } as const;
let pool: Pool;
let policy: Policy;
let app: FastifyInstance;
let appWithoutOperator: FastifyInstance;

before(async () => {
  pool = createPool(testDatabaseUrl());
  policy = await loadPolicy(loadConfig({}).policyFile);
  app = buildApp({ pool, policy, operator: OPERATOR });
  appWithoutOperator = buildApp({ pool, policy, operator: null });
});

beforeEach(async () => {
  await resetDatabase(pool);
  await migrate(pool);
});

after(async () => {
  await app.close();
  await appWithoutOperator.close();
  await pool.end();
});

async function openCase(title = 'Customer wants a CSV export'): Promise<Case> {
  const res = await app.inject({ method: 'POST', url: '/api/cases', payload: { title, source: 'mail' } });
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

async function propose(caseId: string, overrides: Record<string, unknown> = {}): Promise<Action> {
  const res = await app.inject({ method: 'POST', url: '/api/actions', payload: actionBody(caseId, overrides) });
  assert.equal(res.statusCode, 201, res.body);
  return res.json<Action>();
}

async function auditEntries(): Promise<AuditEntry[]> {
  const res = await app.inject({ method: 'GET', url: '/api/audit?limit=1000' });
  assert.equal(res.statusCode, 200);
  return res.json<{ entries: AuditEntry[] }>().entries;
}

async function verify() {
  const res = await app.inject({ method: 'GET', url: '/api/audit/verify' });
  assert.equal(res.statusCode, 200);
  return res.json<{ ok: boolean; checked: number; seq?: number; reason?: string }>();
}

test('health, operator and policy', async () => {
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/health' })).json(), { ok: true });
  assert.deepEqual((await app.inject({ method: 'GET', url: '/api/me' })).json(), { operator: OPERATOR });
  assert.equal((await app.inject({ method: 'GET', url: '/api/policy' })).json<Policy>().version, policy.version);
});

test('a T2 action is queued, logged with the policy version, and the chain verifies', async () => {
  const opened = await openCase();
  const action = await propose(opened.id);
  assert.equal(action.status, 'queued');
  assert.equal(action.riskTier, 'T2');
  assert.equal(action.riskReason, 'Reaches the customer and cannot be taken back.');
  assert.equal(action.policyVersion, policy.version);
  assert.equal(action.decision, null);

  assert.deepEqual((await app.inject({ method: 'GET', url: `/api/actions/${action.id}` })).json(), action);
  assert.deepEqual((await app.inject({ method: 'GET', url: `/api/cases/${opened.id}/actions` })).json(), [action]);

  const entries = await auditEntries();
  assert.deepEqual(
    entries.map((e) => [e.seq, e.eventType, `${e.actor.type}:${e.actor.id}`, e.policyVersion]),
    [
      [1, 'case.opened', 'system:api', null],
      [2, 'action.proposed', 'agent:clarifier', null],
      [3, 'action.evaluated', 'system:policy-engine', policy.version],
    ],
  );
  assert.deepEqual(entries[2]?.payload, { tier: 'T2', decision: 'queue', reason: action.riskReason, rule: 'mail.send' });
  assert.deepEqual(await verify(), { ok: true, checked: 3, lastSeq: 3, lastHash: entries[2]?.hash });
});

test('the policy approves T1, rejects denied types and queues unknown ones as T3', async () => {
  const opened = await openCase();
  const internal = await propose(opened.id, { agentId: 'intake', type: 'ticket.create' });
  assert.equal(internal.status, 'approved');
  assert.deepEqual(internal.decision?.by, { type: 'system', id: 'policy-engine' });

  const payment = await propose(opened.id, { type: 'payment.card.charge' });
  assert.equal(payment.status, 'rejected');
  assert.equal(payment.riskTier, 'T3');

  const unknown = await propose(opened.id, { type: 'crm.contact.update' });
  assert.deepEqual([unknown.status, unknown.riskTier], ['queued', 'T3']);
});

test('the operator approves a queued action; it is recorded and cannot be decided twice', async () => {
  const opened = await openCase();
  const action = await propose(opened.id);

  const res = await app.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { comment: '  Looks good.  ' } });
  assert.equal(res.statusCode, 200, res.body);
  const approved = res.json<Action>();
  assert.equal(approved.status, 'approved');
  assert.deepEqual(approved.decision?.by, OPERATOR);
  assert.equal(approved.decision?.comment, 'Looks good.');

  const last = (await auditEntries()).at(-1);
  assert.equal(last?.eventType, 'action.approved');
  assert.deepEqual(last?.actor, OPERATOR);
  assert.equal(last?.policyVersion, policy.version);
  assert.deepEqual(last?.payload, { comment: 'Looks good.', tier: 'T2' });

  const again = await app.inject({ method: 'POST', url: `/api/actions/${action.id}/reject`, payload: {} });
  assert.equal(again.statusCode, 409);
  assert.equal((await verify()).ok, true);
});

test('the operator rejects a queued action, with or without a comment', async () => {
  const opened = await openCase();
  const action = await propose(opened.id);
  const res = await app.inject({ method: 'POST', url: `/api/actions/${action.id}/reject` });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json<Action>().status, 'rejected');
  assert.equal(res.json<Action>().decision?.comment, null);
  assert.equal((await auditEntries()).at(-1)?.eventType, 'action.rejected');
});

test('actions decided by the policy cannot be decided by a human', async () => {
  const opened = await openCase();
  const internal = await propose(opened.id, { type: 'ticket.create' });
  const res = await app.inject({ method: 'POST', url: `/api/actions/${internal.id}/reject`, payload: {} });
  assert.equal(res.statusCode, 409);
});

test('without an operator, decisions are refused and nothing changes', async () => {
  const opened = await openCase();
  const action = await propose(opened.id);
  const before = await auditEntries();
  const res = await appWithoutOperator.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: {} });
  assert.equal(res.statusCode, 403);
  assert.equal((await app.inject({ method: 'GET', url: `/api/actions/${action.id}` })).json<Action>().status, 'queued');
  assert.equal((await auditEntries()).length, before.length);
});

test('deciding an unknown action is a 404', async () => {
  const res = await app.inject({ method: 'POST', url: '/api/actions/00000000-0000-4000-8000-000000000000/approve', payload: {} });
  assert.equal(res.statusCode, 404);
});

test('actions can be listed by status, cases with their counts', async () => {
  const first = await openCase('First');
  const second = await openCase('Second');
  const queued = await propose(first.id);
  await propose(first.id, { type: 'ticket.create' });
  await propose(second.id, { type: 'ticket.comment' });

  const inbox = await app.inject({ method: 'GET', url: '/api/actions?status=queued' });
  assert.deepEqual(inbox.json<Action[]>().map((a) => a.id), [queued.id]);
  assert.equal((await app.inject({ method: 'GET', url: '/api/actions?status=maybe' })).statusCode, 400);

  const cases = (await app.inject({ method: 'GET', url: '/api/cases' })).json<CaseSummary[]>();
  const byTitle = Object.fromEntries(cases.map((c) => [c.title, [c.actionCount, c.queuedCount]]));
  assert.deepEqual(byTitle, { First: [2, 1], Second: [1, 0] });
});

test('the audit log can be filtered by case and paged', async () => {
  const first = await openCase('A');
  const second = await openCase('B');
  await propose(first.id);

  const byCase = await app.inject({ method: 'GET', url: `/api/audit?caseId=${first.id}` });
  assert.deepEqual(
    byCase.json<{ entries: AuditEntry[] }>().entries.map((e) => e.eventType),
    ['case.opened', 'action.proposed', 'action.evaluated'],
  );

  const page = await app.inject({ method: 'GET', url: '/api/audit?afterSeq=1&limit=1' });
  const body = page.json<{ entries: AuditEntry[]; nextAfterSeq: number }>();
  assert.deepEqual(body.entries.map((e) => e.subject.id), [second.id]);
  assert.equal(body.nextAfterSeq, 2);
});

test('an action for an unknown case is rejected and leaves no audit entry', async () => {
  const res = await app.inject({
    method: 'POST',
    url: '/api/actions',
    payload: actionBody('00000000-0000-4000-8000-000000000000'),
  });
  assert.equal(res.statusCode, 404);
  assert.deepEqual(await auditEntries(), []);
});

test('invalid bodies are rejected', async () => {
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
    const res = await app.inject({ method: 'POST', url: '/api/actions', payload });
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  const action = await propose(opened.id);
  const bad = await app.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { approved: true } });
  assert.equal(bad.statusCode, 400);
});

test('the database refuses to change or delete audit entries', async () => {
  await openCase();
  await assert.rejects(pool.query(`UPDATE audit_entries SET payload = '{}'`), /append-only: UPDATE/);
  await assert.rejects(pool.query('DELETE FROM audit_entries'), /append-only: DELETE/);
  await assert.rejects(pool.query('TRUNCATE audit_entries'), /append-only: TRUNCATE/);
});

test('a change made around the trigger is detected by verify', async () => {
  const opened = await openCase();
  await propose(opened.id);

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
      app.inject({ method: 'POST', url: '/api/actions', payload: actionBody(opened.id, { payload: { n: i } }) }),
    ),
  );
  assert.ok(responses.every((res) => res.statusCode === 201));

  const entries = await auditEntries();
  const expected = 1 + 2 * count;
  assert.deepEqual(
    entries.map((e) => e.seq),
    Array.from({ length: expected }, (_, i) => i + 1),
  );
  const result = await verify();
  assert.equal(result.ok, true);
  assert.equal(result.checked, expected);
});

test('the demo seed fills the inbox and keeps the chain intact', async () => {
  const result = await seedDemo(createServices(pool, policy));
  assert.deepEqual(result, { cases: 3, actions: 10, queued: 4 });
  const inbox = (await app.inject({ method: 'GET', url: '/api/actions?status=queued' })).json<Action[]>();
  assert.deepEqual(inbox.map((a) => a.type).sort(), ['crm.contact.update', 'deploy.production', 'mail.send', 'pr.merge']);
  assert.equal((await verify()).ok, true);
});
