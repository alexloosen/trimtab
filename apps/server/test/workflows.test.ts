import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { defaultCatalog, N8nConnector, signN8nBody } from '@trimtab/connectors';
import { WORKFLOW_ACTION, type WorkflowConnection, type WorkflowMapping } from '@trimtab/core';
import { parsePolicy } from '@trimtab/policy';
import type { Services } from '../src/services/index.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';

const connector = new N8nConnector({
  baseUrl: 'https://workflows.example.org', token: 'test-token', secret: 'test-only', types: [WORKFLOW_ACTION],
});
const policy = parsePolicy(`
id: invoice-rehearsal
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: workflow.write, agent: invoices, tier: T2, decision: allow, reason: Synthetic ledger. }
  - { match: workflow.write, tier: T2, decision: deny, reason: Untrusted writer. }
`);
let services: Services;
const context = useTestApp({ catalog: defaultCatalog([connector]), callbacks: connector, policy: fixedPolicy(policy),
  onReady: async ready => { services = ready; } });
const api = apiClient(context);
const mapping: WorkflowMapping = {
  name: 'Invoice intake', reporterId: 'invoices', reference: 'number', title: 'label', source: 'link', fields: ['region'],
};
const write = { step: 'Post invoice', revision: 'revision', amount: 'total', threshold: 100, timeoutMinutes: 5 };
const sample = { number: 'INV-42', label: 'December supplies', link: 'https://example.org/invoices/42', region: 'West' };
const admin = (url: string, payload?: object) => api.inject({ method: 'POST', url, payload });
const send = (token: string, url: string, payload?: object) =>
  context.app.inject({ method: 'POST', url, headers: { authorization: 'Bearer ' + token }, payload });

async function setup(t: TestContext, governed = false, reporterId = 'invoices') {
  const token = await api.registerAgent(reporterId);
  const created = await admin('/api/workflows', { ...mapping, reporterId, ...(governed && { write }) });
  assert.equal(created.statusCode, 200, created.body);
  const path = '/api/workflows/' + created.json<WorkflowConnection>().id;
  const post = (part: string, body?: object) => send(token, path + '/' + part, body);
  const start = (execution: number, data: object = sample) => post('start', { execution: String(execution), workflow: 'invoice', data });
  const report = (runId: string, event: string, sequence: number) => post('report', { runId, event, sequence });
  const read = async () => (await api.inject({ url: '/api/workflows' })).json<WorkflowConnection[]>()[0];
  const receipts: string[] = [];
  let mode = 'ok';
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.href, 'https://workflows.example.org/webhook/trimtab-workflow-write');
    assert.equal(init.redirect, 'error');
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-trimtab-token'), 'test-token');
    assert.equal(headers.get('x-trimtab-signature'), signN8nBody('test-only', String(init.body)));
    const body = JSON.parse(String(init.body));
    if (mode === 'offline') throw new Error('Unreachable');
    if (body.event === 'probe') return Response.json({ challenge: mode === 'wrong' ? 'wrong' : body.challenge });
    assert.equal(body.event, 'execute');
    const receipt = () => send(token, '/api/actions/' + body.actionId + '/test-receipt');
    const result = await receipt();
    assert.equal(result.json().recorded, true, result.body);
    assert.equal((await receipt()).json().recorded, false);
    receipts.push(body.actionId);
    if (mode === 'lost') throw new Error('Response lost after writing');
    return Response.json(result.json());
  });
  const enable = async () => {
    const probe = await post('probe');
    assert.equal(probe.statusCode, 200, probe.body);
    if ((await read())?.write) {
      const result = await admin(path + '/enable');
      assert.equal(result.statusCode, 200, result.body);
    }
  };
  return { token, path, post, start, report, read, receipts, enable, simulate: (next: string) => { mode = next; } };
}

test('Observe verifies the reporter, groups executions, records coverage and refuses unsafe or incomplete input', async t => {
  const w = await setup(t);
  assert.equal((await api.inject({ url: '/api/workflows' }, 'auditor')).statusCode, 403);
  assert.equal((await w.start(1)).statusCode, 409);
  assert.equal((await send(await api.registerAgent('other'), w.path + '/probe')).statusCode, 403);
  await w.enable();
  assert.equal((await services.cases.list()).length, 0);
  assert.equal((await w.start(1, { ...sample, number: undefined })).statusCode, 400);
  assert.match((await w.read())?.issue ?? '', /number/);
  assert.equal((await w.start(1, { ...sample, secret: 'sensitive' })).statusCode, 400);
  assert.equal((await w.start(1, { ...sample, link: sample.link + '?key=hidden' })).statusCode, 400);
  const first = await w.start(1);
  assert.equal(first.statusCode, 200, first.body);
  const { caseId, externalRunId } = first.json();
  const history = await services.cases.history(caseId);
  assert.equal(history.events.at(-1)?.connection, mapping.name);
  const origin = { kind: 'connection', name: mapping.name };
  assert.deepEqual((await services.cases.externalRuns(caseId))[0]?.origin, origin);
  assert.deepEqual((await services.cases.list())[0]?.externalRuns[0]?.origin, origin);
  assert.deepEqual(history.steps, [], 'reporting alone cannot offer a hold');
  assert.equal((await w.post('propose', { runId: externalRunId })).statusCode, 403);
  assert.equal((await w.start(2)).json().caseId, caseId);
  const other = (await w.start(3, { ...sample, number: 'INV-43' })).json();
  assert.notEqual(other.caseId, caseId);
  for (const [i, event] of ['progress', 'waiting', 'succeeded'].entries()) {
    const result = await w.report(externalRunId, event, i + 2);
    assert.equal(result.statusCode, 200, result.body);
  }
  assert.equal((await w.report(other.externalRunId, 'failed', 2)).statusCode, 200);
  assert.equal((await w.start(1)).json().outcome, 'already_reported');
  const current = await w.read();
  assert.ok(current?.lastReport);
  assert.deepEqual(current.coverage, ['failed', 'progress', 'start', 'succeeded', 'waiting']);
  assert.equal(current.openRuns, 1);
  assert.equal((await services.cases.list()).length, 2);
  assert.deepEqual(await services.cases.actionsOf(caseId), []);
  await admin('/api/agents/invoices/rotate');
  assert.equal((await w.post('probe')).statusCode, 401);
  assert.equal((await w.read())?.status, 'credential_changed');
  assert.equal((await api.verify()).ok, true);
});

test('a write requires a verified return path, and a lost acknowledgement or a fresh execution cannot duplicate it', async t => {
  const w = await setup(t, true);
  assert.equal((await admin(w.path + '/enable')).statusCode, 409);
  await w.post('probe');
  for (const failure of ['wrong', 'offline']) {
    w.simulate(failure);
    assert.equal((await admin(w.path + '/enable')).statusCode, 409);
    assert.match((await w.read())?.issue ?? '', /Executor check failed/);
  }
  const input = { ...sample, revision: 1, total: 100 };
  assert.equal((await w.start(4, input)).statusCode, 409);
  w.simulate('lost');
  await w.enable();
  const first = (await w.start(4, input)).json();
  assert.equal(first.outcome, 'start');
  assert.equal((await services.cases.history(first.caseId)).steps[0]?.name, mapping.name);
  const propose = () => w.post('propose', { runId: first.externalRunId });
  const proposal = await propose();
  assert.equal(proposal.statusCode, 200, proposal.body);
  const { actionId, status } = proposal.json();
  assert.equal(status, 'approved');
  assert.equal((await propose()).json().actionId, actionId);
  assert.equal((await send(w.token, '/api/actions', { caseId: first.caseId, type: 'workflow.write', target: {}, payload: {}, reason: 'Bypass' })).statusCode, 403);
  assert.equal((await w.report(first.externalRunId, 'succeeded', 2)).statusCode, 409);
  await services.execution.drain();
  assert.equal((await services.actions.get(actionId)).status, 'executed');
  assert.equal((await w.report(first.externalRunId, 'succeeded', 2)).statusCode, 200);
  assert.equal((await w.start(5, input)).json().outcome, 'already_completed');
  assert.deepEqual(w.receipts, [actionId]);
  const events = (await api.auditEntries()).filter(e => e.subject.id === actionId);
  assert.equal(events.filter(e => e.eventType === 'workflow.written').length, 1);
  assert.equal(events.filter(e => e.eventType === 'action.evaluated').length, 1);
  assert.equal((await services.cases.actionsOf(first.caseId)).length, 1);
  const corrected = (await w.start(6, { ...input, revision: 2, total: 101 })).json();
  assert.equal(corrected.caseId, first.caseId);
  assert.equal(corrected.outcome, 'start');
  const next = (await w.post('propose', { runId: corrected.externalRunId })).json();
  assert.equal(next.status, 'queued');
  assert.equal((await admin(w.path + '/disconnect')).statusCode, 409);
  assert.equal((await send(w.token, '/api/actions/' + next.actionId + '/test-receipt')).statusCode, 409);
  const approval = await admin('/api/actions/' + next.actionId + '/approve', { revision: 1 });
  assert.equal(approval.statusCode, 200, approval.body);
  await services.execution.drain();
  assert.deepEqual(w.receipts, [actionId, next.actionId]);
  await w.report(corrected.externalRunId, 'succeeded', 2);
  assert.equal((await admin(w.path + '/disconnect')).statusCode, 200);
  assert.equal((await w.post('probe')).statusCode, 409);
  assert.equal((await api.verify()).ok, true);
});

test('rejection, timeout and server-side expiry prevent writes even when a client stops polling', async t => {
  const w = await setup(t, true);
  await w.enable();
  for (const execution of [10, 11]) {
    const start = (await w.start(execution, { ...sample, revision: execution, total: 101 })).json();
    const clock = t.mock.method(Date, 'now', () => new Date().getTime() - (execution === 11 ? 600_000 : 0));
    const action = (await w.post('propose', { runId: start.externalRunId })).json();
    clock.mock.restore();
    assert.equal(action.status, 'queued');
    const inbox = await api.inject({ method: 'GET', url: '/api/actions?status=queued&readyOnly=true' }, 'approver');
    assert.equal(inbox.statusCode, 200, inbox.body);
    assert.equal(inbox.json().length, execution === 10 ? 1 : 0);
    if (execution === 10) assert.equal((await admin('/api/actions/' + action.actionId + '/reject', { revision: 1 })).statusCode, 200);
    else assert.equal((await admin('/api/actions/' + action.actionId + '/approve', { revision: 1 })).statusCode, 409);
    await services.execution.drain();
    const final = await services.actions.get(action.actionId);
    assert.equal(final.status, 'rejected');
    if (execution === 11) assert.match(final.decision?.comment ?? '', /timed out/);
    await w.report(start.externalRunId, 'cancelled', 2);
  }
  assert.deepEqual(w.receipts, []);
  assert.equal((await api.verify()).ok, true);
});

test('a threshold cannot relax a policy denial', async t => {
  const w = await setup(t, true, 'untrusted');
  await w.enable();
  const first = (await w.start(7, { ...sample, revision: 1, total: 1 })).json();
  const proposed = await w.post('propose', { runId: first.externalRunId });
  assert.equal(proposed.json().status, 'rejected', proposed.body);
  assert.deepEqual(w.receipts, []);
});

test('a missing receipt holds the next revision until the administrator verifies no write', async t => {
  const w = await setup(t, true);
  await w.enable();
  const start = (execution: number, revision: number) => w.start(execution, { ...sample, revision, total: 12 });
  const first = (await start(1, 1)).json();
  await w.post('propose', { runId: first.externalRunId });
  w.simulate('offline');
  await services.execution.drain();
  const failed = (await services.cases.actionsOf(first.caseId))[0];
  assert.equal(failed?.status, 'failed');
  assert.equal(failed.execution?.reconciliation, 'required');
  assert.equal((await admin('/api/actions/' + failed.id + '/reconcile', {
    attemptId: failed.execution.attemptId, outcome: 'observed', note: 'Cannot override the test ledger',
  })).statusCode, 409);
  await w.report(first.externalRunId, 'failed', 2);
  assert.equal((await start(2, 2)).json().outcome, 'needs_reconciliation');
  assert.equal((await admin(`/api/cases/${first.caseId}/external-runs/${first.externalRunId}/confirm-stopped`,
    { sequence: 2, evidence: 'Stopped the execution and checked the empty ledger.' })).statusCode, 200);
  assert.equal((await services.actions.get(failed.id)).execution?.reconciliation, 'absent');
  assert.equal((await services.execution.metrics()).uncertain, 0);
  const event = (await api.auditEntries()).find(entry => entry.eventType === 'action.reconciled');
  assert.equal(event?.payload.attemptId, failed.execution.attemptId);
  assert.equal(event?.policyVersion, failed.policyVersion);
  assert.equal((await start(3, 2)).json().outcome, 'start');
  assert.deepEqual(w.receipts, []);
});

test('adding a gate preserves observed cases, drains running observations and requires a fresh return check', async t => {
  const w = await setup(t);
  await w.enable();
  const first = (await w.start(1)).json();
  const add = () => admin(w.path + '/add-approval', write);
  assert.equal((await add()).statusCode, 409);
  await w.report(first.externalRunId, 'succeeded', 2);
  const added = await add();
  assert.equal(added.statusCode, 200, added.body);
  assert.equal(added.json().status, 'awaiting_executor');
  assert.equal((await add()).statusCode, 409);
  const data = { ...sample, total: 102, revision: 1 };
  assert.equal((await w.start(2, data)).statusCode, 409);
  await w.enable();
  w.simulate('wrong');
  assert.equal((await admin(w.path + '/enable')).statusCode, 409);
  assert.equal((await w.start(2, data)).statusCode, 409);
  w.simulate('ok');
  await w.enable();
  const response = await w.start(2, data);
  assert.equal(response.statusCode, 200, response.body);
  const next = response.json();
  assert.equal(next.caseId, first.caseId);
  assert.equal((await w.post('propose', { runId: next.externalRunId })).json().status, 'queued');
  assert.equal((await api.verify()).ok, true);
});
