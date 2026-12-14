import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { actionType, defaultCatalog, type Connector } from '@trimtab/connectors';
import type { Action, Agent, CasePipeline, OutboxEntry } from '@trimtab/core';
import { claimNextAction, failAction } from '@trimtab/db';
import { createServices, type RollbackItem } from '../src/services/index.ts';
import { apiClient, useTestApp, fixedPolicy } from './helpers.ts';

// The shipped policy: it grants Trimtab's own agent the undo types, and rates them T1.
const context = useTestApp();
const api = apiClient(context);

let token: string;
let caseId: string;

beforeEach(async () => {
  token = await api.registerAgent('clarifier');
  caseId = (await api.openCase()).id;
});

async function executed(overrides: Record<string, unknown>): Promise<Action> {
  const action = await api.propose(token, caseId, overrides);
  if (action.status === 'queued') await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision } }, 'approver');
  await context.services.execution.drain();
  return context.services.actions.get(action.id);
}

const undo = (id: string, who: 'approver' | 'auditor' = 'approver') =>
  api.inject({ method: 'POST', url: `/api/actions/${id}/undo`, payload: { reason: 'Created on the wrong board.' } }, who);

for (const outcome of ['observed', 'absent'] as const) {
  test('an interrupted undo stays blocked until verified and records the effect as ' + outcome, async () => {
    const ticket = await executed({ type: 'ticket.create' });
    const request = (await undo(ticket.id)).json<Action>();
    assert.equal((await claimNextAction(context.pool, 300))?.action.id, request.id);
    const failed = await failAction(context.pool, request.id, 'No receipt', true);
    assert.equal((await undo(ticket.id)).statusCode, 409);
    const response = await api.inject({ method: 'POST', url: '/api/actions/' + request.id + '/reconcile',
      payload: { attemptId: failed.execution?.attemptId, outcome, note: 'Checked the ticket history' } });
    assert.equal(response.statusCode, 200);
    assert.equal((await undo(ticket.id)).statusCode, outcome === 'observed' ? 409 : 201);
  });
}

test("a person undoes an action: Trimtab's agent proposes the undo for them, and the executor carries it out", async () => {
  const ticket = await executed({ type: 'ticket.create' });
  assert.equal(ticket.status, 'executed');
  assert.equal((await undo(ticket.id, 'auditor')).statusCode, 403);

  const response = await undo(ticket.id);
  assert.equal(response.statusCode, 201, response.body);
  const proposed = response.json<Action>();
  assert.deepEqual(
    [proposed.type, proposed.agentId, proposed.requestedBy, proposed.target, proposed.riskTier, proposed.status],
    ['ticket.create.undo', 'trimtab', { type: 'human', id: 'approver' }, { actionId: ticket.id }, 'T1', 'approved'],
  );
  await context.services.execution.drain();
  const outbox = (await api.inject({ method: 'GET', url: '/api/outbox' })).json<OutboxEntry[]>();
  assert.equal(outbox[0]?.summary, 'Undid: Ticket on fitness-app: Export workouts as CSV');

  assert.equal((await undo(ticket.id)).statusCode, 409, 'undone already');
  assert.equal((await undo(proposed.id)).statusCode, 400, 'an undo is not undone in turn');
  const audit = await api.auditEntries();
  assert.deepEqual(
    audit.filter((e) => e.eventType === 'action.proposed' && e.subject.id === proposed.id).map((e) => `${e.actor.type}:${e.actor.id}`),
    ['human:approver'],
    'the proposal is recorded as the person who asked',
  );
  assert.ok(
    audit.some((e) => e.eventType === 'agent.registered' && e.subject.id === 'trimtab'),
    "Trimtab's agent is registered on first use",
  );
});

test("rolling a case back pauses its pipeline and undoes what can be undone, newest first, while naming what can't", async () => {
  const ticket = await executed({ type: 'ticket.create' });
  const comment = await executed({ type: 'ticket.comment' });
  const mail = await executed({ type: 'mail.send' });
  // The agent is paused, as after an incident: undoing still works, since Trimtab's agent does it.
  await context.services.switches.pauseAgent('clarifier', 'It went wrong.', { type: 'human', id: 'approver' });

  // A real mail can't be taken back; in this test it is simulated, so make mail.send irreversible.
  const sender: Connector = { id: 'real-mail', describe: () => ({ name: 'Test', real: true, details: [] }), actionTypes: [actionType('mail.send')], execute: async () => ({ summary: 'Sent.' }) };
  const services = createServices(context.pool, fixedPolicy(context.defaultPolicy), { catalog: defaultCatalog([sender]) });
  const plan = await services.undo.rollback(caseId, 'The customer withdrew the request.', { type: 'human', id: 'approver' });
  assert.deepEqual(
    plan.map((item) => [item.action.id, item.undo.state, item.undo.reason]),
    [
      [mail.id, 'not possible', "Trimtab can't undo a mail.send"],
      [comment.id, 'in progress', null],
      [ticket.id, 'in progress', null],
    ],
  );
  await services.execution.drain();
  assert.deepEqual(
    (await services.undo.plan(caseId)).map((item) => item.undo.state),
    ['not possible', 'undone', 'undone'],
  );
  // The app's own catalog simulates mail.send, so there it could be undone in the outbox.
  const viaApi = (await api.inject({ method: 'GET', url: `/api/cases/${caseId}/rollback` }, 'auditor')).json<RollbackItem[]>();
  assert.deepEqual(
    viaApi.map((item) => item.undo.state),
    ['possible', 'undone', 'undone'],
  );
  const pipeline = (await api.inject({ method: 'GET', url: `/api/cases/${caseId}/pipeline` }, 'auditor')).json<CasePipeline>();
  assert.deepEqual(pipeline.paused?.by, { type: 'human', id: 'approver' });
  assert.equal((await api.inject({ method: 'GET', url: '/api/agents/clarifier' })).json<Agent>().status, 'paused');
});

test('without a compensation, an action the policy rates T1 counts as T2 and waits for a person', async () => {
  const commenter: Connector = { id: 'real-tickets', describe: () => ({ name: 'Test', real: true, details: [] }), actionTypes: [actionType('ticket.comment')], execute: async () => ({ summary: 'Commented.' }) };
  const services = createServices(context.pool, fixedPolicy(context.policy), { catalog: defaultCatalog([commenter]) });
  const action = await services.actions.propose({ ...api.actionBody(caseId, { type: 'ticket.comment' }), agentId: 'clarifier' } as never);
  assert.deepEqual([action.riskTier, action.status], ['T2', 'queued']);
  assert.match(action.riskReason ?? '', /Trimtab can't undo it, though, so it counts as T2\.$/);
});

test('a read has nothing to undo, and rolling back to a step undoes it and what came after, not what came before', async () => {
  const read = await executed({ type: 'mail.read', target: { mailbox: 'support', messageId: 'm-1' }, payload: {} });
  const ticket = await executed({ type: 'ticket.create' });
  const comment = await executed({ type: 'ticket.comment' });
  const close = await executed({ type: 'ticket.close', target: { board: 'fitness-app', ticket: 'FIT-1' }, payload: {} });

  const before = (await api.inject({ method: 'GET', url: `/api/cases/${caseId}/rollback` }, 'auditor')).json<RollbackItem[]>();
  assert.deepEqual(
    before.map((item) => [item.action.id, item.undo.state, item.undo.how]),
    [
      [close.id, 'possible', 'Records the undo in the outbox (simulated)'],
      [comment.id, 'possible', 'Records the undo in the outbox (simulated)'],
      [ticket.id, 'possible', 'Records the undo in the outbox (simulated)'],
      [read.id, 'nothing to undo', null],
    ],
  );

  const response = await api.inject(
    { method: 'POST', url: `/api/cases/${caseId}/rollback`, payload: { reason: 'The comment was wrong.', from: comment.id } },
    'approver',
  );
  assert.equal(response.statusCode, 200, response.body);
  assert.deepEqual(
    response.json<RollbackItem[]>().map((item) => item.undo.state),
    ['in progress', 'in progress', 'possible', 'nothing to undo'],
  );
  const undos = (await api.inject({ method: 'GET', url: `/api/cases/${caseId}/actions` })).json<Action[]>().filter((action) => action.type.endsWith('.undo'));
  assert.deepEqual(
    undos.map((action) => [action.type, action.reason]),
    [
      ['ticket.close.undo', 'Rollback of the case to before ticket.comment: The comment was wrong.'],
      ['ticket.comment.undo', 'Rollback of the case to before ticket.comment: The comment was wrong.'],
    ],
    'newest first, and the reason says how far back',
  );

  const outside = await api.inject({ method: 'POST', url: `/api/cases/${caseId}/rollback`, payload: { reason: 'x', from: crypto.randomUUID() } }, 'approver');
  assert.equal(outside.statusCode, 400);
});

test("undoing a sent mail sends a retraction with the person's text, waits for a person, and doesn't make mail.send reversible", async () => {
  const mail = await executed({ type: 'mail.send' });
  const [item] = (await api.inject({ method: 'GET', url: `/api/cases/${caseId}/rollback` }, 'auditor')).json<RollbackItem[]>();
  assert.deepEqual([item?.undo.state, item?.undo.restores, item?.undo.accepts], ['possible', false, ['body']]);

  const refused = await api.inject(
    { method: 'POST', url: `/api/actions/${mail.id}/undo`, payload: { reason: 'Wrong customer.', payload: { subject: 'x' } } },
    'approver',
  );
  assert.equal(refused.statusCode, 400, 'only what the undo type takes');

  const response = await api.inject(
    { method: 'POST', url: `/api/actions/${mail.id}/undo`, payload: { reason: 'Wrong customer.', payload: { body: 'Please ignore our last mail.' } } },
    'approver',
  );
  assert.equal(response.statusCode, 201, response.body);
  const retraction = response.json<Action>();
  assert.deepEqual(
    [retraction.type, retraction.payload, retraction.riskTier, retraction.status],
    ['mail.send.undo', { body: 'Please ignore our last mail.' }, 'T2', 'queued'],
    'the shipped policy rates a retraction like the mail itself',
  );
  assert.equal(context.services.actions.reversible('mail.send'), false, 'a retraction is no way back');
  assert.equal(context.services.actions.reversible('ticket.create'), true);
});
