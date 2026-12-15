import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Action, Case, CaseSummary } from '@trimtab/core';
import type { Policy } from '@trimtab/policy';
import { apiClient, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const APPROVER = { type: 'human', id: 'approver' };
let token: string;

beforeEach(async () => {
  token = await api.registerAgent('clarifier');
});

test('health is public; the policy needs a login', async () => {
  assert.deepEqual((await api.inject({ method: 'GET', url: '/api/health' }, 'anonymous')).json(), { ok: true });
  assert.equal((await api.inject({ method: 'GET', url: '/api/policy' }, 'anonymous')).statusCode, 401);
  assert.equal((await api.inject({ method: 'GET', url: '/api/policy' }, 'auditor')).json<Policy>().version, context.policy.version);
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

  assert.deepEqual((await api.inject({ method: 'GET', url: `/api/actions/${action.id}` }, 'auditor')).json(), action);
  assert.deepEqual((await api.inject({ method: 'GET', url: `/api/cases/${opened.id}/actions` }, 'auditor')).json(),
    [{ ...action, configuredExecutor: { id: 'outbox', mode: 'simulated' } }]);

  const entries = (await api.auditEntries()).filter((e) => e.caseId === opened.id);
  assert.deepEqual(
    entries.map((e) => [e.eventType, `${e.actor.type}:${e.actor.id}`, e.policyVersion]),
    [
      ['case.opened', 'human:approver', null],
      ['action.proposed', 'agent:clarifier', null],
      ['action.evaluated', 'system:policy-engine', context.policy.version],
    ],
  );
  assert.deepEqual(entries[2]?.payload, { tier: 'T2', decision: 'queue', reason: action.riskReason, rule: 'mail.send', limitedBy: null });
  assert.equal((await api.verify()).ok, true);
});

test('agents can open cases too, recorded as the agent', async () => {
  const res = await context.app.inject({
    method: 'POST',
    url: '/api/cases',
    headers: { authorization: `Bearer ${token}` },
    payload: { title: 'Opened by intake', source: 'mail' },
  });
  assert.equal(res.statusCode, 201, res.body);
  const entry = (await api.auditEntries()).at(-1);
  assert.deepEqual([entry?.eventType, entry?.actor], ['case.opened', { type: 'agent', id: 'clarifier' }]);
  assert.equal((await api.inject({ method: 'POST', url: '/api/cases', payload: { title: 'x' } }, 'auditor')).statusCode, 403);
});

test('opening a case with a description stores the opening brief without emitting a mail message.received event', async () => {
  const res = await api.inject(
    {
      method: 'POST',
      url: '/api/cases',
      payload: {
        title: 'Direct console task',
        source: 'console',
        description: 'Add a keyboard shortcut to approve queued actions.',
      },
    },
    'approver',
  );
  assert.equal(res.statusCode, 201, res.body);
  const opened = res.json<Case>();
  assert.equal(opened.source, 'console');

  const msgRes = await api.inject({ method: 'GET', url: `/api/cases/${opened.id}/messages` }, 'auditor');
  assert.equal(msgRes.statusCode, 200, msgRes.body);
  const messages = msgRes.json<{ messageId: string; text: string; from: { name: string | null } }[]>();
  assert.equal(messages.length, 1);
  assert.equal(messages[0]?.messageId, `case:${opened.id}:brief`);
  assert.equal(messages[0]?.text, 'Add a keyboard shortcut to approve queued actions.');

  const entries = (await api.auditEntries()).filter((e) => e.caseId === opened.id);
  assert.equal(entries.filter((e) => e.eventType === 'case.opened').length, 1);
  assert.equal(typeof entries[0]?.payload.descriptionSha256, 'string');
  assert.equal(entries.filter((e) => e.eventType === 'message.received').length, 0);
});

test('approvers can post human steering notes on a case and plan.propose queues as T2 under the default policy', async () => {
  const opened = await api.openCase('Plan and steer');
  const forbidden = await api.inject({ method: 'POST', url: `/api/cases/${opened.id}/notes`, payload: { text: 'Not allowed' } }, 'auditor');
  assert.equal(forbidden.statusCode, 403);

  const noteRes = await api.inject(
    { method: 'POST', url: `/api/cases/${opened.id}/notes`, payload: { text: 'Keep zero new runtime dependencies.' } },
    'approver',
  );
  assert.equal(noteRes.statusCode, 201, noteRes.body);
  const { message } = noteRes.json<{ message: { messageId: string; text: string }; run: null }>();
  assert.match(message.messageId, /^steering:/);
  assert.equal(message.text, 'Keep zero new runtime dependencies.');

  const noteAudit = (await api.auditEntries()).filter((e) => e.caseId === opened.id && e.eventType === 'case.note');
  assert.equal(noteAudit.length, 1);
  assert.equal(noteAudit[0]?.actor.type, 'human');
  const history = await context.services.cases.history(opened.id);
  const note = history.events.find(entry => entry.kind === 'case.note');
  assert.equal(note?.comment, message.text);
  assert.deepEqual(note?.actor, noteAudit[0]?.actor);
  assert.ok(!JSON.stringify(noteAudit).includes(message.text));

  // plan.propose is granted to planner and rated T2 in the shipped default policy.
  const plannerToken = await api.registerAgent('planner');
  const planRes = await context.app.inject({
    method: 'POST',
    url: '/api/actions',
    headers: { authorization: `Bearer ${plannerToken}` },
    payload: {
      caseId: opened.id,
      type: 'plan.propose',
      target: { case: `TT-${opened.number}` },
      payload: {
        summary: 'Add dash immunity flag to player state',
        plan: '1. Guard damage handler during dash.\n2. Add unit tests.',
        acceptanceCriteria: ['Player takes 0 damage while dashing', 'Damage resumes immediately after dash ends'],
      },
      reason: 'Requesting approval of the implementation plan before coding.',
    },
  });
  assert.equal(planRes.statusCode, 201, planRes.body);
  const plan = planRes.json<Action>();
  assert.equal(plan.riskTier, 'T2');
  assert.equal(plan.status, 'queued');

  // Cockpit endpoint summarizes waiting actions, T3 count, and 30-day first-pass approval rate.
  const beforeCockpit = await api.inject({ method: 'GET', url: '/api/cockpit' }, 'auditor');
  assert.equal(beforeCockpit.statusCode, 200, beforeCockpit.body);
  const beforeData = beforeCockpit.json<{ queuedActionsCount: number; metrics: { decidedLast30Days: number; firstPassApprovalRate: number | null } }>();
  assert.equal(beforeData.queuedActionsCount, 1);
  assert.equal(beforeData.metrics.decidedLast30Days, 0);

  await api.inject({ method: 'POST', url: `/api/actions/${plan.id}/approve`, payload: { revision: plan.revision, comment: 'Looks good' } }, 'approver');
  const afterCockpit = await api.inject({ method: 'GET', url: '/api/cockpit' }, 'auditor');
  assert.equal(afterCockpit.statusCode, 200, afterCockpit.body);
  const afterData = afterCockpit.json<{ queuedActionsCount: number; metrics: { decidedLast30Days: number; firstPassApprovalRate: number | null } }>();
  assert.equal(afterData.queuedActionsCount, 0);
  assert.equal(afterData.metrics.decidedLast30Days, 1);
  assert.equal(afterData.metrics.firstPassApprovalRate, 100);
});

test('only admins can restart or delete a case, and deleting preserves an intact append-only audit chain', async () => {
  const opened = await api.openCase('Cleanup test case');
  const proposed = await context.app.inject({
    method: 'POST',
    url: '/api/actions',
    headers: { authorization: `Bearer ${token}` },
    payload: api.actionBody(opened.id),
  });
  assert.equal(proposed.statusCode, 201, proposed.body);

  // Approvers and auditors cannot restart or delete cases.
  assert.equal((await api.inject({ method: 'POST', url: `/api/cases/${opened.id}/restart`, payload: {} }, 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'DELETE', url: `/api/cases/${opened.id}` }, 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'DELETE', url: `/api/cases/${opened.id}` }, 'auditor')).statusCode, 403);

  // Admin restarts the case: queued actions are rejected and case.restarted is audited.
  const restartRes = await api.inject({ method: 'POST', url: `/api/cases/${opened.id}/restart`, payload: { clearQueued: true } }, 'admin');
  assert.equal(restartRes.statusCode, 200, restartRes.body);
  const restarted = restartRes.json<{ rejectedQueuedCount: number; run: null }>();
  assert.equal(restarted.rejectedQueuedCount, 1);
  assert.equal(restarted.run, null);

  // Admin deletes the case: operational rows disappear, but the audit chain stays intact and records case.deleted.
  const deleteRes = await api.inject({ method: 'DELETE', url: `/api/cases/${opened.id}` }, 'admin');
  assert.equal(deleteRes.statusCode, 200, deleteRes.body);
  assert.equal(deleteRes.json<{ deleted: boolean }>().deleted, true);

  const missing = await api.inject({ method: 'GET', url: `/api/cases/${opened.id}` }, 'auditor');
  assert.equal(missing.statusCode, 404);

  const entries = (await api.auditEntries()).filter((e) => e.caseId === opened.id);
  assert.ok(entries.some((e) => e.eventType === 'case.restarted'));
  assert.ok(entries.some((e) => e.eventType === 'case.deleted'));
  assert.equal((await api.verify()).ok, true, 'audit hash chain remains intact after case deletion');
});

test('opening a case for the same ticket again returns the first case and records nothing new', async () => {
  const open = (title: string) =>
    context.app.inject({
      method: 'POST',
      url: '/api/cases',
      headers: { authorization: `Bearer ${token}` },
      payload: { title, source: 'clickup', externalRef: 'clickup:86c1abcd', url: 'https://app.clickup.com/t/86c1abcd' },
    });
  // Two workflow runs for the same ticket at once still share one case.
  const [first, second] = await Promise.all([open('Dash ability'), open('Dash ability')]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 201]);
  const opened = first.json<Case>();
  assert.equal(second.json<Case>().id, opened.id);
  assert.equal(opened.externalRef, 'clickup:86c1abcd');
  assert.equal(opened.url, 'https://app.clickup.com/t/86c1abcd');

  const later = await open('Renamed in the meantime');
  assert.equal(later.statusCode, 200);
  assert.deepEqual(later.json<Case>(), opened, 'finding a case leaves it as it was');
  const openedEntries = (await api.auditEntries()).filter((e) => e.eventType === 'case.opened' && e.caseId === opened.id);
  assert.equal(openedEntries.length, 1);
  assert.deepEqual(openedEntries[0]?.payload, {
    title: 'Dash ability',
    source: 'clickup',
    number: opened.number,
    externalRef: 'clickup:86c1abcd',
    url: 'https://app.clickup.com/t/86c1abcd',
  });

  const other = await context.app.inject({
    method: 'POST',
    url: '/api/cases',
    headers: { authorization: `Bearer ${token}` },
    payload: { title: 'Another ticket', externalRef: 'clickup:86c1ffff' },
  });
  assert.equal(other.statusCode, 201);
  assert.notEqual(other.json<Case>().id, opened.id);
});

test('a case link must be a web address', async () => {
  const res = await context.app.inject({
    method: 'POST',
    url: '/api/cases',
    headers: { authorization: `Bearer ${token}` },
    payload: { title: 'Sneaky', url: 'javascript:alert(1)' },
  });
  assert.equal(res.statusCode, 400);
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

test('an approver approves a queued action; it is recorded and cannot be decided twice', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);

  const res = await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision, comment: '  Looks good.  ' } }, 'approver');
  assert.equal(res.statusCode, 200, res.body);
  const approved = res.json<Action>();
  assert.equal(approved.status, 'approved');
  assert.deepEqual(approved.decision?.by, APPROVER);
  assert.equal(approved.decision?.comment, 'Looks good.');

  const last = (await api.auditEntries()).at(-1);
  assert.equal(last?.eventType, 'action.approved');
  assert.deepEqual(last?.actor, APPROVER);
  assert.equal(last?.policyVersion, context.policy.version);
  assert.deepEqual(last?.payload, { revision: action.revision, comment: 'Looks good.', tier: 'T2', channel: 'console' });

  const again = await api.inject({ method: 'POST', url: `/api/actions/${action.id}/reject`, payload: { revision: action.revision } }, 'approver');
  assert.equal(again.statusCode, 409);
  assert.equal((await api.verify()).ok, true);
});

test('an approver rejects a queued action, with or without a comment', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  const res = await api.inject({ method: 'POST', url: `/api/actions/${action.id}/reject`, payload: { revision: action.revision } }, 'approver');
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json<Action>().status, 'rejected');
  assert.equal(res.json<Action>().decision?.comment, null);
  assert.equal((await api.auditEntries()).at(-1)?.eventType, 'action.rejected');
});

test('admins can decide, auditors and agents cannot, and nothing changes when refused', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  const before = (await api.auditEntries()).length;

  assert.equal((await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision } }, 'auditor')).statusCode, 403);
  assert.equal((await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision } }, 'anonymous')).statusCode, 401);
  const asAgent = await context.app.inject({
    method: 'POST',
    url: `/api/actions/${action.id}/approve`,
    headers: { authorization: `Bearer ${token}` },
    payload: {},
  });
  assert.equal(asAgent.statusCode, 401, 'an agent can never approve its own actions');
  assert.equal((await api.inject({ method: 'GET', url: `/api/actions/${action.id}` }, 'auditor')).json<Action>().status, 'queued');
  assert.equal((await api.auditEntries()).length, before);

  assert.equal((await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision } }, 'admin')).statusCode, 200);
});

test('actions decided by the policy cannot be decided by a human', async () => {
  const opened = await api.openCase();
  const internal = await api.propose(token, opened.id, { type: 'ticket.create' });
  const res = await api.inject({ method: 'POST', url: `/api/actions/${internal.id}/reject`, payload: { revision: internal.revision } }, 'approver');
  assert.equal(res.statusCode, 409);
});

test('deciding an unknown action is a 404', async () => {
  const res = await api.inject({ method: 'POST', url: '/api/actions/00000000-0000-4000-8000-000000000000/approve', payload: {} }, 'approver');
  assert.equal(res.statusCode, 404);
});

test('actions can be listed by status, cases with their counts', async () => {
  const first = await api.openCase('First');
  const second = await api.openCase('Second');
  const queued = await api.propose(token, first.id);
  await api.propose(token, first.id, { type: 'ticket.create' });
  await api.propose(token, second.id, { type: 'ticket.comment' });

  const inbox = await api.inject({ method: 'GET', url: '/api/actions?status=queued' }, 'auditor');
  assert.deepEqual(inbox.json<Action[]>().map((a) => a.id), [queued.id]);
  assert.equal((await api.inject({ method: 'GET', url: '/api/actions?status=maybe' }, 'auditor')).statusCode, 400);

  const cases = (await api.inject({ method: 'GET', url: '/api/cases' }, 'auditor')).json<CaseSummary[]>();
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
  const bad = await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision, approved: true } }, 'approver');
  assert.equal(bad.statusCode, 400);
});
