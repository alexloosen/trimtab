import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { releaseVersionedLock } from '@trimtab/connectors';
import type { WorkerCommand } from '@trimtab/core';
import { listCases } from '@trimtab/db';
import { buildApp } from '../src/app.ts';
import { createServices } from '../src/services/index.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';

const context = useTestApp({ runBackgroundJobs: false });
const api = apiClient(context);
const source = { scheduler: 'n8n', trigger: 'schedule', intervalMinutes: 5, worker: 'Bridge',
  queue: 'Ready', requiredLabel: 'ready', excludedLabels: ['busy', 'blocked'] };

async function setup(controls: Record<string, unknown> | null = { stop: true, lockLabel: 'busy' }) {
  const token = await api.registerAgent('worker');
  const other = await api.registerAgent('other');
  const { id } = await api.openCase();
  const base = '/api/cases/' + id;
  const post = (url: string, payload: Record<string, unknown>, bearer = token) =>
    context.app.inject({ method: 'POST', url, headers: { authorization: 'Bearer ' + bearer }, payload });
  const start = (executionId = 'job:1', requestRevision = 1) => post(base + '/external-claims',
    { step: 'implementation', executionId, attempt: 1, requestRevision, source, ...(controls && { controls }) });
  const grant = await start();
  assert.equal(grant.statusCode, 200, grant.body);
  const runId = grant.json().externalRunId;
  const path = base + '/external-runs/' + runId;
  const read = (bearer = token) => context.app.inject({ url: path + '/command', headers: { authorization: 'Bearer ' + bearer } });
  const human = (url: string, payload: Record<string, unknown>, role: 'approver' | 'auditor' | 'admin' = 'approver') =>
    api.inject({ method: 'POST', url, payload }, role);
  const stop = (role: 'approver' | 'auditor' = 'approver') => human(path + '/commands',
    { kind: 'stop', reason: 'Wrong branch selected' }, role);
  const receipt = (actionId: string, status: string, bearer = token) => post(path + '/receipt', { actionId, status }, bearer);
  const report = (status: string, sequence = 2, extra = {}) => post(base + '/external-runs',
    { status, executionId: 'job:1', attempt: 1, sequence, ...extra });
  const hold = (held = true, version = 0) => human(base + '/step-control',
    { step: 'implementation', held, version, reason: 'Check the destination' });
  const observe = (version: number, labels = ['ready', 'busy']) => post(path + '/source', { version, labels });
  const repair = (version: number) => human(path + '/commands',
    { kind: 'release_lock', version, holdVersion: 1, reason: 'Worker exited and no writes reached the destination.' });
  const approve = (actionId: string) => human('/api/actions/' + actionId + '/approve', { revision: 1 }, 'admin');
  return { id, runId, start, stop, other, read, receipt, report, hold, observe, repair, approve, path, token };
}

test('only the owning reporter can acknowledge and confirm a governed stop on the exact attempt', async () => {
  const { id, runId, start, stop, other, read, receipt, report, path, token, approve } = await setup();
  assert.equal((await stop('auditor')).statusCode, 403);
  const forged = await api.proposeRaw(token, api.actionBody(id, { type: 'worker.stop', target: { runId }, payload: {} }));
  assert.equal(forged.statusCode, 403);
  assert.equal((await read(other)).statusCode, 403);
  assert.equal((await api.inject({ url: path + '/command' })).statusCode, 401);
  const requested = await stop();
  assert.equal(requested.statusCode, 200, requested.body);
  const action = requested.json();
  assert.equal(action.status, 'queued');
  assert.equal(action.requestedBy.id, 'approver');
  assert.ok(action.policyVersion);
  assert.equal((await read()).json().command, null);
  assert.equal((await approve(action.id)).statusCode, 200);
  const executed = await context.services.execution.runOnce();
  assert.equal(executed?.status, 'executed', executed?.execution?.error ?? '');
  const command = (await read()).json().command;
  assert.equal(command.actionId, action.id);
  assert.equal(command.runId, runId);
  assert.equal(command.state, 'requested');
  assert.deepEqual((await report('running')).json().command, command);
  assert.equal((await stop()).statusCode, 409);
  assert.equal((await receipt(action.id, 'acknowledged', other)).statusCode, 403);
  assert.equal((await receipt(randomUUID(), 'acknowledged')).statusCode, 409);
  assert.equal((await receipt(action.id, 'confirmed')).statusCode, 409);
  for (const status of ['acknowledged', 'acknowledged', 'confirmed', 'confirmed']) {
    assert.equal((await receipt(action.id, status)).statusCode, 200);
  }
  assert.equal((await read()).json().command, null);
  assert.equal((await report('running', 3)).statusCode, 409);
  const run = (await context.services.cases.externalRuns(id))[0];
  assert.ok(run);
  assert.equal(run.status, 'cancelled');
  assert.equal(run.control?.stop?.state, 'confirmed');
  assert.equal((await start('job:2', 2)).json().outcome, 'start');
  assert.equal((await receipt(action.id, 'acknowledged')).statusCode, 409);
  const audit = (await api.auditEntries()).filter(entry => entry.eventType.startsWith('worker_command.'));
  assert.deepEqual(audit.map(entry => entry.eventType), ['worker_command.requested', 'worker_command.acknowledged', 'worker_command.confirmed']);
  assert.ok(audit.every(entry => entry.policyVersion === action.policyVersion && entry.subject.id === runId));
  assert.equal((await api.verify()).ok, true);
});

test('an unreachable worker retains its claim and a late command cannot follow it to a new attempt', async () => {
  const { id, stop, report, start, receipt, approve } = await setup();
  const action = (await stop()).json();
  await approve(action.id);
  await context.services.execution.runOnce();
  assert.equal((await start('job:2', 2)).json().outcome, 'needs_reconciliation');
  assert.equal((await context.services.cases.list())[0]?.externalRuns[0]?.control?.stop?.state, 'requested');
  assert.equal((await receipt(action.id, 'acknowledged')).statusCode, 200);
  assert.equal((await start('job:3', 2)).json().outcome, 'needs_reconciliation');
  assert.equal((await report('failed')).statusCode, 200);
  assert.equal((await context.services.cases.list())[0]?.externalRuns[0]?.control?.stop?.state, 'unconfirmed');
  assert.equal((await start('job:4', 2)).json().outcome, 'start');
  assert.equal((await receipt(action.id, 'confirmed')).statusCode, 409);
  assert.equal((await context.services.cases.externalRuns(id)).find(r => r.executionId === 'job:4')?.status, 'running');
});

test('only one concurrent stop can reach approval and the command survives replacement of the service', async () => {
  const { id, stop, read, approve, runId } = await setup();
  const requests = await Promise.all([stop(), stop()]);
  assert.deepEqual(requests.map(r => r.statusCode).sort(), [200, 409]);
  const action = requests.find(r => r.statusCode === 200)?.json();
  await approve(action.id);
  const restarted = createServices(context.pool, fixedPolicy(context.policy));
  assert.equal((await restarted.execution.runOnce())?.status, 'executed');
  assert.equal((await restarted.execution.runOnce()), null);
  assert.equal((await read()).json().command.actionId, action.id);
  const history = await restarted.cases.history(id);
  assert.equal(history.outlook?.[0]?.runId, runId);
  assert.equal(history.outlook?.[0]?.control?.stop?.state, 'requested');
  const proposal = history.events.find(event => event.kind === 'action.proposed');
  assert.deepEqual(proposal?.actor, { type: 'human', id: 'approver' });
  assert.equal((await api.verify()).ok, true);
});

test('a later hold invalidates an old repair and an operator cannot promote another label to a lock', async () => {
  const { observe, hold, repair, report, id, token } = await setup();
  await hold();
  await observe(3);
  await report('failed');
  await hold(false, 1);
  await hold(true, 2);
  assert.equal((await repair(3)).statusCode, 409);
  const invalid = await context.app.inject({ method: 'POST', url: '/api/cases/' + id + '/external-claims',
    headers: { authorization: 'Bearer ' + token },
    payload: { executionId: 'other', attempt: 1, step: 'checking', requestRevision: 1, source, controls: { lockLabel: 'ready' } } });
  assert.equal(invalid.statusCode, 400);
});

test('a reporter must opt in and the worker handoff closes the window for delayed stops', async () => {
  const { stop, report, read, approve } = await setup();
  await approve((await stop()).json().id);
  assert.equal((await report('running', 2, { handoff: true })).statusCode, 200);
  assert.equal((await context.services.execution.runOnce())?.status, 'failed');
  assert.equal((await read()).json().command, null);
  assert.equal((await stop()).statusCode, 409);
});

test('a fresh server refuses both competing polls until the operator explicitly resumes the step', async t => {
  const { id, token, report, hold } = await setup();
  await hold();
  await report('failed');
  const restarted = buildApp({ pool: context.pool, policy: fixedPolicy(context.policy) });
  t.after(async () => { await restarted.close(); });
  const race = (poll: number) => Promise.all([poll, poll + 1].map(async number => {
    const result = await restarted.inject({
      method: 'POST', url: '/api/cases/' + id + '/external-claims', headers: { authorization: 'Bearer ' + token },
      payload: { executionId: 'poll:' + number, attempt: 1, step: 'implementation', requestRevision: 2, source },
    });
    assert.equal(result.statusCode, 200, result.body);
    return result.json().outcome;
  }));
  assert.deepEqual(await race(1), ['needs_reconciliation', 'needs_reconciliation']);
  await hold(false, 1);
  assert.deepEqual((await race(3)).sort(), ['already_running', 'start']);
  assert.equal((await api.verify()).ok, true);
});

test('a reporting-only grant accepts no remote command', async () => {
  const { stop, repair } = await setup(null);
  assert.equal((await stop()).statusCode, 409);
  assert.equal((await repair(1)).statusCode, 409);
});

test('concurrent retries record one observation and cannot replace a lock at the same version', async () => {
  const { observe } = await setup();
  const responses = await Promise.all(Array.from({ length: 12 }, () => observe(4)));
  assert.ok(responses.every(response => response.statusCode === 200));
  assert.equal(responses.filter(response => response.json().recorded).length, 1);
  assert.equal((await observe(4, ['ready'])).statusCode, 409);
  assert.equal((await api.auditEntries()).filter(entry => entry.eventType === 'external_step.observed').length, 1);
});

test('a changed source snapshot invalidates approval and a successful repair leaves its hold intact', async () => {
  const { id, observe, repair, hold, report, approve, read, receipt, start } = await setup();
  assert.equal((await observe(1, ['private'])).statusCode, 400);
  assert.equal((await observe(1)).statusCode, 200);
  assert.equal((await repair(1)).statusCode, 409);
  await hold();
  assert.equal((await repair(1)).statusCode, 409);
  await report('failed');
  const first = (await repair(1)).json();
  assert.equal(first.status, 'queued');
  assert.equal((await read()).json().command, null);
  await observe(2, ['blocked']);
  assert.equal((await observe(1)).statusCode, 409);
  assert.equal((await context.services.cases.list()).find(item => item.id === id)?.queuedCount, 0);
  assert.equal((await approve(first.id)).statusCode, 409);
  assert.equal((await api.inject({ method: 'POST', url: '/api/actions/' + first.id + '/reject', payload: { revision: 1 } }, 'admin')).statusCode, 200);
  assert.equal(await context.services.execution.runOnce(), null);
  assert.equal((await read()).json().command, null);
  await observe(3);
  const next = (await repair(3)).json();
  await approve(next.id);
  assert.equal((await context.services.execution.runOnce())?.status, 'executed');
  const command = (await read()).json().command;
  assert.equal(command.label, 'busy');
  assert.equal(command.version, 3);
  await receipt(next.id, 'acknowledged');
  assert.equal((await hold(false, 1)).statusCode, 409);
  await receipt(next.id, 'confirmed');
  assert.equal((await start('job:2', 2)).json().outcome, 'needs_reconciliation');
  assert.deepEqual((await context.services.cases.list()).find(item => item.id === id)?.heldSteps, ['implementation']);
  assert.equal((await hold(false, 1)).statusCode, 200);
  assert.equal((await start('job:3', 2)).json().outcome, 'start');
  assert.equal((await api.verify()).ok, true);
});

test('a late receipt confirms only the reviewed lock after a newer lock has been observed', async () => {
  const { id, report, hold, observe, repair, approve, receipt, read } = await setup();
  await report('failed');
  await hold();
  await observe(4);
  const action = (await repair(4)).json();
  await approve(action.id);
  await context.services.execution.runOnce();
  assert.equal((await receipt(action.id, 'acknowledged')).statusCode, 200);
  // The source released version 4. Its next poll reaches Trimtab before the successful receipt.
  await observe(5);
  assert.equal((await hold(false, 1)).statusCode, 409);
  assert.equal((await receipt(action.id, 'confirmed')).statusCode, 200);
  assert.equal((await read()).json().command, null);
  const control = (await context.services.cases.externalRuns(id))[0]?.control;
  assert.ok(control?.release?.kind === 'release_lock');
  assert.equal(control.release.version, 4);
  assert.equal(control.observation?.version, 5);
  assert.equal((await repair(5)).json().status, 'queued');
});

test('unresolved writes block source repair even after a worker failure', async () => {
  const { id, runId, token, hold, report, observe, repair } = await setup();
  await api.propose(token, id, { externalRunId: runId });
  await hold();
  await observe(3);
  await report('failed');
  assert.equal((await repair(3)).statusCode, 409);
});

test('a provider replacing a lock between acknowledgement and execution keeps its newer lock', async t => {
  const { runId, report, hold, observe, repair, approve, read, receipt } = await setup();
  await report('failed');
  await hold();
  await observe(4);
  const action = (await repair(4)).json();
  await approve(action.id);
  await context.services.execution.runOnce();
  const command: WorkerCommand = (await read()).json().command;
  assert.equal(command.kind, 'release_lock');
  let version = 4;
  let writes = 0;
  const source = createServer((request, response) => {
    assert.equal(request.method, 'DELETE');
    assert.equal(request.url, '/tickets/7/locks/busy');
    assert.ok(request.headers['idempotency-key']);
    if (request.headers['if-match'] !== '"' + version + '"') return response.writeHead(412).end();
    writes++;
    return response.writeHead(204).end();
  });
  source.listen(0, '127.0.0.1');
  await once(source, 'listening');
  t.after(() => { source.close(); });
  const address = source.address();
  assert.ok(address && typeof address !== 'string');
  const binding = { runId, label: 'busy', endpoint: new URL('http://127.0.0.1:' + address.port + '/tickets/7/locks/busy') };
  await assert.rejects(releaseVersionedLock(binding, command), /acknowledged/);
  await receipt(action.id, 'acknowledged');
  const acknowledged = (await read()).json().command;
  await assert.rejects(releaseVersionedLock({ ...binding, runId: randomUUID() }, acknowledged), /attempt/);
  version++;
  const result = await releaseVersionedLock(binding, acknowledged);
  assert.equal(result.status, 'declined');
  assert.equal(writes, 0);
  assert.equal((await receipt(result.actionId, result.status)).statusCode, 200);
  await observe(version);
  const replacement = (await repair(version)).json();
  await approve(replacement.id);
  await context.services.execution.runOnce();
  await receipt(replacement.id, 'acknowledged');
  const actual = await releaseVersionedLock(binding, (await read()).json().command);
  assert.equal(actual.status, 'confirmed');
  assert.equal(writes, 1);
  await receipt(actual.actionId, actual.status);
  assert.equal((await read()).json().command, null);
});

test('a current failure and partial measurements survive pagination while a passing retry retires the alert', async () => {
  const { id, token, runId, report, start } = await setup(null);
  const record = (externalRunId: string, status: string) => context.app.inject({
    method: 'POST', url: '/api/cases/' + id + '/verifications', headers: { authorization: 'Bearer ' + token },
    payload: { externalRunId, kind: 'checks', status, summary: 'Test suite' },
  });
  assert.equal((await record(runId, 'failed')).statusCode, 201);
  await report('failed', 2, { details: { costUsd: 0 } });
  await api.openCase('Later case');
  const current = async () => (await listCases(context.pool, 1)).find(item => item.id === id)?.attention;
  assert.equal((await current())?.failedChecks, 1);
  const retry = (await start('job:2', 2)).json();
  assert.equal((await record(retry.externalRunId, 'passed')).statusCode, 201);
  assert.equal((await current())?.failedChecks, 0);
  assert.deepEqual((await current())?.cost, { usd: 0, measured: 1, attempts: 2, incomplete: true });
});

test('ticket attention retains old decisions and counts each started attempt once, including unknown costs', async () => {
  const { id, runId, token, report, start } = await setup(null);
  const proposal = await api.propose(token, id, { type: 'mail.send', externalRunId: runId });
  await report('running', 2, { details: { costUsd: 1.2 } });
  await report('failed', 3, { details: { costUsd: 1.3 } });
  await start('job:2');
  await api.openCase('Another ticket');
  const item = (await listCases(context.pool, 1)).find(item => item.id === id);
  assert.equal(item?.attention?.nextDecisionId, proposal.id);
  assert.deepEqual(item?.attention?.cost, { usd: 1.3, measured: 1, attempts: 1, incomplete: false });
  assert.equal(item?.attention?.failedChecks, 0);
  assert.deepEqual(await listCases(context.pool, 100, undefined, []), []);
});
