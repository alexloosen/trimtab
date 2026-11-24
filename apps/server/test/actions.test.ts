import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Action, CaseSummary } from '@trimtab/core';
import type { Policy } from '@trimtab/policy';
import { apiClient, OPERATOR, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
let token: string;

beforeEach(async () => {
  token = await api.registerAgent('clarifier');
});

test('health, operator and policy', async () => {
  assert.deepEqual((await api.inject({ method: 'GET', url: '/api/health' })).json(), { ok: true });
  assert.deepEqual((await api.inject({ method: 'GET', url: '/api/me' })).json(), { operator: OPERATOR });
  assert.equal((await api.inject({ method: 'GET', url: '/api/policy' })).json<Policy>().version, context.policy.version);
});

test('a T2 action is queued and logged with the agent from the token and the policy version', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  assert.equal(action.agentId, 'clarifier');
  assert.equal(action.status, 'queued');
  assert.equal(action.riskTier, 'T2');
  assert.equal(action.riskReason, 'Reaches the customer and cannot be taken back.');
  assert.equal(action.policyVersion, context.policy.version);
  assert.equal(action.decision, null);

  assert.deepEqual((await api.inject({ method: 'GET', url: `/api/actions/${action.id}` })).json(), action);
  assert.deepEqual((await api.inject({ method: 'GET', url: `/api/cases/${opened.id}/actions` })).json(), [action]);

  const entries = (await api.auditEntries()).filter((e) => e.caseId === opened.id);
  assert.deepEqual(
    entries.map((e) => [e.eventType, `${e.actor.type}:${e.actor.id}`, e.policyVersion]),
    [
      ['case.opened', 'system:api', null],
      ['action.proposed', 'agent:clarifier', null],
      ['action.evaluated', 'system:policy-engine', context.policy.version],
    ],
  );
  assert.deepEqual(entries[2]?.payload, { tier: 'T2', decision: 'queue', reason: action.riskReason, rule: 'mail.send' });
  assert.equal((await api.verify()).ok, true);
});

test('the policy approves T1, rejects denied types and queues unknown ones as T3', async () => {
  const opened = await api.openCase();
  const internal = await api.propose(token, opened.id, { type: 'ticket.create' });
  assert.equal(internal.status, 'approved');
  assert.deepEqual(internal.decision?.by, { type: 'system', id: 'policy-engine' });

  const payment = await api.propose(token, opened.id, { type: 'payment.card.charge' });
  assert.equal(payment.status, 'rejected');
  assert.equal(payment.riskTier, 'T3');

  const unknown = await api.propose(token, opened.id, { type: 'crm.contact.update' });
  assert.deepEqual([unknown.status, unknown.riskTier], ['queued', 'T3']);
});

test('the operator approves a queued action; it is recorded and cannot be decided twice', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);

  const res = await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { comment: '  Looks good.  ' } });
  assert.equal(res.statusCode, 200, res.body);
  const approved = res.json<Action>();
  assert.equal(approved.status, 'approved');
  assert.deepEqual(approved.decision?.by, OPERATOR);
  assert.equal(approved.decision?.comment, 'Looks good.');

  const last = (await api.auditEntries()).at(-1);
  assert.equal(last?.eventType, 'action.approved');
  assert.deepEqual(last?.actor, OPERATOR);
  assert.equal(last?.policyVersion, context.policy.version);
  assert.deepEqual(last?.payload, { comment: 'Looks good.', tier: 'T2' });

  const again = await api.inject({ method: 'POST', url: `/api/actions/${action.id}/reject`, payload: {} });
  assert.equal(again.statusCode, 409);
  assert.equal((await api.verify()).ok, true);
});

test('the operator rejects a queued action, with or without a comment', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  const res = await api.inject({ method: 'POST', url: `/api/actions/${action.id}/reject` });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json<Action>().status, 'rejected');
  assert.equal(res.json<Action>().decision?.comment, null);
  assert.equal((await api.auditEntries()).at(-1)?.eventType, 'action.rejected');
});

test('actions decided by the policy cannot be decided by a human', async () => {
  const opened = await api.openCase();
  const internal = await api.propose(token, opened.id, { type: 'ticket.create' });
  const res = await api.inject({ method: 'POST', url: `/api/actions/${internal.id}/reject`, payload: {} });
  assert.equal(res.statusCode, 409);
});

test('without an operator, decisions are refused and nothing changes', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  const before = await api.auditEntries();
  const res = await context.appWithoutOperator.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: {} });
  assert.equal(res.statusCode, 403);
  assert.equal((await api.inject({ method: 'GET', url: `/api/actions/${action.id}` })).json<Action>().status, 'queued');
  assert.equal((await api.auditEntries()).length, before.length);
});

test('deciding an unknown action is a 404', async () => {
  const res = await api.inject({ method: 'POST', url: '/api/actions/00000000-0000-4000-8000-000000000000/approve', payload: {} });
  assert.equal(res.statusCode, 404);
});

test('actions can be listed by status, cases with their counts', async () => {
  const first = await api.openCase('First');
  const second = await api.openCase('Second');
  const queued = await api.propose(token, first.id);
  await api.propose(token, first.id, { type: 'ticket.create' });
  await api.propose(token, second.id, { type: 'ticket.comment' });

  const inbox = await api.inject({ method: 'GET', url: '/api/actions?status=queued' });
  assert.deepEqual(inbox.json<Action[]>().map((a) => a.id), [queued.id]);
  assert.equal((await api.inject({ method: 'GET', url: '/api/actions?status=maybe' })).statusCode, 400);

  const cases = (await api.inject({ method: 'GET', url: '/api/cases' })).json<CaseSummary[]>();
  const byTitle = Object.fromEntries(cases.map((c) => [c.title, [c.actionCount, c.queuedCount]]));
  assert.deepEqual(byTitle, { First: [2, 1], Second: [1, 0] });
});

test('an action for an unknown case is rejected and leaves no audit entry', async () => {
  const before = await api.auditEntries();
  const res = await api.proposeRaw(token, api.actionBody('00000000-0000-4000-8000-000000000000'));
  assert.equal(res.statusCode, 404);
  assert.equal((await api.auditEntries()).length, before.length);
});

test('invalid bodies are rejected', async () => {
  const opened = await api.openCase();
  const invalid = [
    api.actionBody(opened.id, { type: 'send' }),
    api.actionBody(opened.id, { reason: '' }),
    api.actionBody(opened.id, { payload: 'not an object' }),
    api.actionBody(opened.id, { unexpected: true }),
    api.actionBody('not-a-uuid'),
  ];
  for (const payload of invalid) {
    const res = await api.proposeRaw(token, payload);
    assert.equal(res.statusCode, 400, JSON.stringify(payload));
  }
  const action = await api.propose(token, opened.id);
  const bad = await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { approved: true } });
  assert.equal(bad.statusCode, 400);
});
