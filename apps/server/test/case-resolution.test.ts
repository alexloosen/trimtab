import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import Fastify from 'fastify';
import { N8nConnector, defaultCatalog } from '@trimtab/connectors';
import { type JsonObject } from '@trimtab/core';
import { claimExternalStep, createRun, recordExternalRun } from '@trimtab/db';
import { parsePolicy } from '@trimtab/policy';
import { createServices } from '../src/services/index.ts';
import { apiClient, fixedPolicy, interruptCompletion, useTestApp } from './helpers.ts';

const context = useTestApp({ runBackgroundJobs: false });
const api = apiClient(context);
const provider = Fastify();
const ticket = { taskId: 'csv42', listId: '14', requestRevision: 1, version: 'v100', status: 'to do',
  terminal: false, closeStatus: 'complete' };
const human = { type: 'human' as const, id: 'approver' };
let source: Omit<typeof ticket, 'closeStatus'> & { closeStatus: string | null } = { ...ticket };
let replies = 0;
let closes = 0;
let loseResponse = false;
let simulated = false;
let ignoreWrite = false;
let baseUrl: string;
before(async () => {
  provider.post<{ Body: JsonObject }>('/webhook/reply', async () => {
    replies++;
    return { commentId: '52', ticketVersion: ticket.version, simulated };
  });
  provider.post<{ Body: JsonObject }>('/webhook/trimtab-clickup-close', async (request, res) => {
    if (request.body.event === 'observe') return source;
    assert.equal(request.body.event, 'execute');
    assert.equal(request.headers['idempotency-key'], request.body.actionId);
    closes++;
    if (ignoreWrite) return {};
    source = { ...source, status: 'complete', terminal: true, version: 'v101' };
    if (loseResponse) return res.code(503).send({});
    return source;
  });
  baseUrl = await provider.listen({ host: '127.0.0.1', port: 0 });
});
after(() => provider.close());
beforeEach(async () => {
  source = { ...ticket };
  replies = closes = 0;
  loseResponse = simulated = ignoreWrite = false;
  await api.registerAgent('triage');
});
function installation(queue = false) {
  const connector = new N8nConnector({ baseUrl, secret: 'offline', token: 'fixture', types: [
    { type: 'clickup.triage.reply', webhook: '/webhook/reply' },
    { type: 'clickup.triage.close', webhook: '/webhook/trimtab-clickup-close' },
  ].map(spec => ({ ...spec, description: 'Fixture', target: { type: 'object' }, payload: { type: 'object' } })) });
  const policy = parsePolicy(`
id: tickets
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: clickup.triage.reply, tier: T2, decision: allow, reason: Send instructions. }
  - { match: clickup.triage.close, tier: T2, decision: ${queue ? 'queue' : 'allow'}, reason: Close an answered feature request. }
`);
  return createServices(context.pool, fixedPolicy(policy), { catalog: defaultCatalog([connector]),
    callbacks: { sender: connector, pollMs: 1000, onError: error => assert.fail(String(error)) } });
}
async function answered(automatic = true, queue = false) {
  const services = installation(queue);
  const { case: { id } } = await services.cases.open({ title: 'Export CSV', externalRef: 'clickup:csv42', openedBy: human });
  const reply = await services.actions.propose({ agentId: 'triage', caseId: id, type: 'clickup.triage.reply',
    target: { taskId: 'csv42' }, payload: { kind: 'feature', comment: 'Choose File then Export.', assign: !automatic,
      ...(automatic && { outcome: 'already_implemented', requestRevision: 1, sourceVersion: 'v98' }) }, reason: 'Triage' });
  assert.equal((await services.execution.runOnce())?.status, 'executed');
  return { services, id, reply };
}

test('a confirmed answer closes the ticket and case once even after a lost response and restart', async () => {
  const { services, id } = await answered();
  loseResponse = true;
  await services.execution.retryFollowups();
  const close = (await services.cases.actionsOf(id)).find(action => action.type === 'clickup.triage.close');
  assert.ok(close);
  await interruptCompletion(context.pool, services, close.id);
  assert.equal((await services.cases.get(id)).status, 'open');
  const restarted = installation();
  await restarted.execution.drain();
  await restarted.execution.retryFollowups();
  const item = await services.cases.get(id);
  assert.equal(item.status, 'closed');
  assert.equal(item.ticket?.status, 'complete');
  assert.equal((await services.cases.list())[0]?.ticket?.terminal, true);
  assert.equal(replies, 1);
  assert.equal(closes, 1);
  assert.equal((await api.auditEntries()).filter(entry => entry.eventType === 'case.closed').length, 1);
  assert.equal((await api.verify()).ok, true);
});

test('a follow-up assignment stays open until a person checks the earlier answer and proposes one close', async () => {
  const { services, id, reply } = await answered(false);
  await services.execution.retryFollowups();
  assert.equal((await services.cases.actionsOf(id)).length, 1);
  assert.equal((await api.inject({ method: 'POST', url: '/api/cases/' + id + '/ticket/close',
    payload: { replyId: reply.id, version: ticket.version } }, 'auditor')).statusCode, 403);
  await assert.rejects(services.actions.propose({ agentId: 'triage', caseId: id, type: 'clickup.triage.close',
    reason: 'Untrusted', target: {}, payload: {} }), /confirmed triage reply/);
  await services.tickets.refresh(id, human);
  await assert.rejects(services.tickets.review(id, reply.id, 'v99', human), /Check the current ticket/);
  const close = await services.tickets.review(id, reply.id, ticket.version, human);
  assert.equal(close.requestedBy?.id, human.id);
  assert.ok(close.policyVersion);
  await services.execution.drain();
  assert.equal((await services.cases.get(id)).status, 'closed');
  assert.equal(replies, 1);
  assert.equal(closes, 1);
});

test('an active attempt defers closure and a queued close reserves this case until rejection', async () => {
  const { services, id } = await answered(true, true);
  const report = { executionId: 'job:1', attempt: 1 };
  await recordExternalRun(context.pool, id, 'triage', { ...report, status: 'running', sequence: 1 });
  await services.execution.retryFollowups();
  assert.equal((await services.cases.actionsOf(id)).length, 1);
  await recordExternalRun(context.pool, id, 'triage', { ...report, status: 'succeeded', sequence: 2 });
  await services.execution.retryFollowups();
  const close = (await services.cases.actionsOf(id)).find(action => action.type === 'clickup.triage.close');
  assert.ok(close && close.status === 'queued');
  assert.equal((await services.cases.list())[0]?.ticketClose?.status, 'queued');
  const start = () => claimExternalStep(context.pool, id, 'triage',
    { step: 'implementation', requestRevision: 1, executionId: 'impl:1', attempt: 1 });
  await assert.rejects(start(), /awaiting closure/);
  await services.actions.decide(close.id, { approve: false, by: human, revision: 1 });
  await services.execution.retryFollowups();
  assert.equal((await services.cases.actionsOf(id)).length, 2);
  assert.equal((await start()).outcome, 'start');
  assert.equal(closes, 0);
});

test('a concurrent implementation grant and closure proposal cannot both win', async () => {
  const { services, id, reply } = await answered(false, true);
  await services.tickets.refresh(id, human);
  const outcomes = await Promise.allSettled([
    services.tickets.review(id, reply.id, ticket.version, human),
    claimExternalStep(context.pool, id, 'triage', {
      step: 'implementation', requestRevision: 1, executionId: 'impl:2', attempt: 1 }),
  ]);
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
  assert.equal((await api.verify()).ok, true);
});

test('simulated replies never trigger a ClickUp write', async () => {
  simulated = true;
  const { services, id } = await answered();
  await services.execution.retryFollowups();
  assert.equal((await services.cases.get(id)).status, 'open');
  assert.equal(closes, 0);
});

test('an unavailable closure connector leaves a visible reason without dispatching', async () => {
  const { services, id } = await answered();
  await context.services.execution.retryFollowups();
  assert.match((await services.cases.get(id)).ticketIssue ?? '', /Connect the ClickUp/);
  assert.equal(closes, 0);
});

test('a missing list mapping leaves the case open with a specific explanation', async () => {
  const { services, id } = await answered();
  source.closeStatus = null;
  await services.execution.retryFollowups();
  assert.match((await services.cases.get(id)).ticketIssue ?? '', /unique closed status/);
  assert.equal(closes, 0);
});

test('competing follow-ups reserve one closure without leaving a stale warning', async () => {
  const { services, id } = await answered(true, true);
  await Promise.all([services.execution.retryFollowups(), installation(true).execution.retryFollowups()]);
  assert.equal((await services.cases.actionsOf(id)).length, 2);
  assert.equal((await services.cases.get(id)).ticketIssue, undefined);
});

test('a changed source ticket blocks automatic closure even when the original reply succeeded', async () => {
  const { services, id } = await answered();
  source.version = 'v102';
  await services.execution.retryFollowups();
  assert.match((await services.cases.get(id)).ticketIssue ?? '', /changed/);
  assert.equal(closes, 0);
});

test('the executor checks the current destination again after human approval', async () => {
  const { services, id } = await answered(true, true);
  await services.execution.retryFollowups();
  const close = (await services.cases.actionsOf(id)).find(action => action.type === 'clickup.triage.close');
  assert.ok(close);
  await services.actions.decide(close.id, { approve: true, by: human, revision: 1 });
  source.requestRevision = 2;
  await services.execution.drain();
  assert.equal(closes, 0);
  assert.equal((await services.cases.get(id)).status, 'open');
});

test('a positive webhook response without a terminal read leaves the case open for reconciliation', async () => {
  const { services, id } = await answered();
  ignoreWrite = true;
  await services.execution.retryFollowups();
  await services.execution.drain();
  await installation().execution.retryFollowups();
  assert.equal((await services.cases.get(id)).status, 'open');
  assert.equal(closes, 1);
  assert.equal((await services.cases.actionsOf(id)).find(a => a.type === 'clickup.triage.close')?.execution?.reconciliation, 'required');
});

test('closed cases refuse starts and deliberate reopen invalidates the old answer and claim revision', async () => {
  const { services, id } = await answered();
  await services.execution.retryFollowups();
  await services.execution.drain();
  const closed = await services.cases.get(id);
  assert.ok(closed.resolution);
  await assert.rejects(services.cases.restart(id, human, {}), /closed/);
  const start = (requestRevision: number) => claimExternalStep(context.pool, id, 'triage',
    { step: 'implementation', requestRevision, executionId: 'impl:1', attempt: 1 });
  await assert.rejects(start(1), /closed/);
  await assert.rejects(createRun(context.pool, { caseId: id, agentId: 'triage', task: 'Edit', startedBy: human,
    model: null, runtime: 'codex', workspace: null }), /closed/);
  source = { ...ticket, requestRevision: 2, version: 'v102' };
  const mismatch = await services.tickets.refresh(id, human);
  assert.equal(mismatch.ticket?.terminal, false);
  assert.equal(mismatch.status, 'closed');
  await services.tickets.reopen(id, closed.resolution.actionId, human);
  await installation().execution.retryFollowups();
  assert.equal((await services.cases.get(id)).status, 'open');
  await assert.rejects(start(1), /newer request/);
  assert.equal((await start(2)).outcome, 'start');
  assert.equal(closes, 1);
  assert.equal((await api.verify()).ok, true);
});

test('an admin can delete a closed case without claims while a queued closure still blocks deletion', async () => {
  const { services, id } = await answered(true, true);
  await services.execution.retryFollowups();
  await assert.rejects(services.cases.delete(id, { type: 'human', id: 'admin' }), /closure is still in flight/);

  const close = (await services.cases.actionsOf(id)).find(action => action.type === 'clickup.triage.close');
  assert.ok(close);
  await services.actions.decide(close.id, { approve: true, by: human, revision: close.revision });
  await services.execution.drain();
  assert.equal((await services.cases.get(id)).status, 'closed');

  const deleted = await services.cases.delete(id, { type: 'human', id: 'admin' });
  assert.equal(deleted.id, id);
  await assert.rejects(services.cases.get(id), /not found/i);
  assert.ok((await api.auditEntries()).some(entry => entry.eventType === 'case.deleted' && entry.caseId === id));
  assert.equal((await api.verify()).ok, true);
});
