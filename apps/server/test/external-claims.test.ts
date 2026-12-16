import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { SERVER, type Action, type StepClaimResult } from '@trimtab/core';
import {
  claimNextAction, completeAction, failAction, findPullRequestByNumber, listCases, recordDelivery, recordPullRequestEvents, trackPullRequest,
} from '@trimtab/db';
import { pipelineEventOf } from '../src/services/pipeline-events.ts';
import { apiClient, useTestApp } from './helpers.ts';

const context = useTestApp({ runBackgroundJobs: false });
const api = apiClient(context);
const first = { step: 'implementation', requestRevision: 1, executionId: 'n8n:41', attempt: 1, workflowId: 'ticket' };
const path = (id: string) => `/api/cases/${id}/external-claims`;
const post = (url: string, token: string, payload: Record<string, unknown>) =>
  context.app.inject({ method: 'POST', url, headers: { authorization: `Bearer ${token}` }, payload });
const claim = (id: string, token: string, overrides: Record<string, unknown> = {}) => post(path(id), token, { ...first, ...overrides });

async function setup() {
  const token = await api.registerAgent('worker');
  const { id } = await api.openCase();
  const poll = async (execution: number, requestRevision = 1) => {
    const response = await claim(id, token, { executionId: 'n8n:' + execution, requestRevision });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<StepClaimResult>();
  };
  const report = async (execution: number, status: string, sequence = 2) => {
    const response = await post(`/api/cases/${id}/external-runs`, token, {
      executionId: 'n8n:' + execution, attempt: 1, sequence, status, details: { workflowId: first.workflowId },
    });
    assert.equal(response.statusCode, 200, response.body);
  };
  return { token, id, poll, report };
}

const source = {
  scheduler: 'n8n', trigger: 'schedule', intervalMinutes: 5, queue: 'Candidates', worker: 'Ticket bridge',
  requiredLabel: 'ready', excludedLabels: ['in-progress', 'review', 'error'],
};

test('a scheduler can look past blocked tickets without opening cases, taking grants or hiding a later hold', async () => {
  const token = await api.registerAgent('worker');
  const other = await api.registerAgent('other');
  const ref = 'ticket:41';
  const opened = await post('/api/cases', token, { title: 'Oldest ticket', externalRef: ref });
  const id = opened.json().id;
  const next = { externalRef: 'ticket:42', requestRevision: 1 };
  const url = '/api/external-claims/select';
  const selection = (revision: number, fallback = true) => ({
    step: first.step, candidates: [{ externalRef: ref, requestRevision: revision }, ...(fallback ? [next] : [])],
  });
  const select = async (revision: number, fallback = true, credential = token) => {
    const response = await post(url, credential, selection(revision, fallback));
    assert.equal(response.statusCode, 200, response.body);
    return response.json().selected;
  };
  assert.equal((await api.inject({ method: 'POST', url, payload: selection(1) }, 'admin')).statusCode, 401);
  assert.equal((await post(url, token, { ...selection(1), step: 'workflow.hidden' })).statusCode, 403);
  for (const candidates of [[], [next, next], [next, { ...next, requestRevision: 2 }],
    [{ externalRef: ' ', requestRevision: 1 }], Array(301).fill(next)]) {
    assert.equal((await post(url, token, { step: first.step, candidates })).statusCode, 400);
  }
  const before = await api.auditEntries();
  assert.equal(await select(1), 0);
  assert.deepEqual(await api.auditEntries(), before);
  assert.equal((await claim(id, token)).json().outcome, 'start');
  assert.equal(await select(1), 1);
  assert.equal(await select(2, false), null);
  await post('/api/cases/' + id + '/external-runs', token, { executionId: first.executionId, attempt: 1,
    sequence: 2, status: 'failed', details: { workflowId: first.workflowId } });
  assert.equal(await select(1), 1);
  assert.equal(await select(2), 0);
  assert.equal(await select(2, true, other), 1);
  const control = (held: boolean, version: number) => api.inject({ method: 'POST', url: '/api/cases/' + id + '/step-control',
    payload: { step: first.step, reason: 'Check the worker', held, version } }, 'approver');
  assert.equal((await control(true, 0)).statusCode, 200);
  assert.equal((await claim(id, token, { executionId: 'n8n:42', requestRevision: 2 })).json().outcome, 'needs_reconciliation');
  const count = (await api.auditEntries()).length;
  assert.equal(await select(2), 1);
  assert.equal(await select(2, false), null);
  assert.equal((await api.auditEntries()).length, count);
  assert.equal((await context.services.cases.list()).length, 1);
  assert.equal((await control(false, 1)).statusCode, 200);
  assert.equal(await select(2), 0);
  const polls = await Promise.all(['43', '44'].map(n => claim(id, token, { executionId: 'n8n:' + n, requestRevision: 2 })));
  assert.deepEqual(polls.map(r => r.json().outcome).sort(), ['already_running', 'start']);
});

test('a grant keeps the source observation separate from reporter identity and later worker snapshots', async () => {
  const { id, token, report } = await setup();
  const history = () => api.inject({ url: '/api/cases/' + id + '/history' }, 'auditor');
  for (const invalid of [{ trigger: 'approved' }, { intervalMinutes: 0 }, { requiredLabel: 'user@example.org' },
    { worker: 'https://worker.test' }, { excludedLabels: ['same', 'same'] }]) {
    assert.equal((await claim(id, token, { source: { ...source, ...invalid } })).statusCode, 400);
  }
  const grant = await claim(id, token, { source });
  assert.equal(grant.json().outcome, 'start');
  assert.equal((await claim(id, token, { source: { ...source, trigger: 'manual' } })).statusCode, 409);
  await report(41, 'running');
  const expected = { kind: 'reported', scheduler: 'n8n', trigger: 'schedule', worker: 'Ticket bridge' };
  const current = async () => (await context.services.cases.list()).find(item => item.id === id)?.externalRuns[0];
  assert.deepEqual((await current())?.origin, expected);
  assert.deepEqual((await context.services.cases.externalRuns(id))[0]?.origin, expected);
  await report(41, 'failed', 3);
  assert.deepEqual((await current())?.origin, expected);
  const events = (await history()).json().events.filter((e: { kind: string }) => e.kind === 'external_run.reported');
  assert.deepEqual(events[0].source, source);
  assert.equal(events[0].requestRevision, 1);
  assert.equal(events[0].step, first.step);
  assert.equal(events[0].actor.id, 'worker');
  assert.ok(!events.at(-1).source);
  // The next request must never inherit the previous worker's trigger.
  assert.equal((await claim(id, token, { requestRevision: 2, executionId: 'n8n:42' })).json().outcome, 'start');
  assert.equal((await current())?.executionId, 'n8n:42');
  assert.equal((await current())?.origin, undefined);
  const attempts = await context.services.cases.externalRuns(id);
  assert.deepEqual(attempts.find(run => run.executionId === 'n8n:41')?.origin, expected);
  assert.equal(attempts.find(run => run.executionId === 'n8n:42')?.origin, undefined);
  assert.equal((await api.verify()).ok, true);
});

test('a case hold survives new polls, leaves current work alone and resumes without replaying a claim', async () => {
  const { id, poll, report, token } = await setup();
  const url = '/api/cases/' + id + '/step-control';
  const payload = { step: first.step, held: true, version: 0, reason: 'Inspect the failed build' };
  const write = { method: 'POST' as const, url, payload };
  assert.equal((await api.inject(write, 'auditor')).statusCode, 403);
  assert.equal((await api.inject(write, 'anonymous')).statusCode, 401);
  assert.equal((await api.inject(write)).statusCode, 409);
  assert.equal((await poll(1)).outcome, 'start');
  const holds = await Promise.all([api.inject(write, 'approver'), api.inject(write, 'approver')]);
  assert.deepEqual(holds.map(res => res.statusCode).sort(), [200, 409]);
  const history = () => api.inject({ url: '/api/cases/' + id + '/history' }, 'auditor');
  assert.deepEqual((await history()).json().steps, [{ step: first.step, held: true, version: 1, reason: payload.reason }]);
  assert.deepEqual((await api.inject({ url: '/api/cases' }, 'auditor')).json()[0].heldSteps, ['implementation']);
  await report(1, 'failed');
  assert.deepEqual((await listCases(context.pool, 0)).map(item => item.id), [id]);
  const blocked = await Promise.all([poll(2, 2), poll(3, 2)]);
  assert.deepEqual(blocked.map(r => r.outcome), ['needs_reconciliation', 'needs_reconciliation']);
  const [skipped] = await context.services.cases.externalRuns(id);
  assert.equal(skipped?.skipReason, 'needs_reconciliation');
  assert.equal(skipped?.stage, 'Held by operator');
  assert.equal((await claim(id, token, { executionId: 'n8n:9', step: 'test' })).json().outcome, 'start');
  const other = await api.openCase('Other request');
  assert.equal((await claim(other.id, token)).json().outcome, 'start');
  const resume = { ...write, payload: { ...payload, version: 1, held: false, reason: 'Build issue resolved' } };
  assert.equal((await api.inject(resume, 'approver')).statusCode, 200);
  assert.deepEqual((await context.services.cases.list()).find(item => item.id === id)?.heldSteps, []);
  assert.equal((await api.inject(write, 'approver')).statusCode, 409);
  assert.equal((await poll(2, 2)).outcome, 'needs_reconciliation');
  assert.equal((await poll(4)).outcome, 'needs_reconciliation');
  const resumed = await Promise.all([poll(5, 2), poll(6, 2)]);
  assert.deepEqual(resumed.map(r => r.outcome).sort(), ['already_running', 'start']);
  const commands = (await api.auditEntries()).filter(entry => entry.eventType.startsWith('external_step.'));
  assert.deepEqual(commands.map(entry => entry.eventType), ['external_step.held', 'external_step.resumed']);
  assert.equal(commands[0]?.actor.type, 'human');
  assert.equal(commands[0]?.payload.reason, payload.reason);
  assert.equal((await api.verify()).ok, true);
});

test('only one competing execution can start a step and even the winner cannot start twice', async () => {
  const { id, poll } = await setup();
  const results = await Promise.all([poll(41), poll(42)]);
  assert.deepEqual(results.map(r => r.outcome).sort(), ['already_running', 'start']);
  const runs = await context.services.cases.externalRuns(id);
  const winner = runs.find(r => r.status === 'running');
  assert.ok(winner);
  assert.equal(winner.id, results.find(r => r.outcome === 'start')?.externalRunId);
  assert.equal(winner.reporterId, 'worker');
  assert.equal(winner.reportedAgent, null);
  assert.equal(runs.find(r => r.status === 'skipped')?.skipReason, 'already_running');
  const before = await api.auditEntries();
  const grants = before.filter(entry => entry.payload.claim && entry.subject.id === winner.id);
  assert.equal(grants.length, 1);
  assert.deepEqual(grants[0]?.actor, { type: 'agent', id: 'worker' });
  assert.deepEqual(grants[0]?.payload.claim, { step: first.step, requestRevision: 1, outcome: 'start' });
  for (const grant of grants) assert.equal(await pipelineEventOf(context.pool, grant), null);
  assert.deepEqual(await poll(41), { outcome: 'already_running' });
  assert.deepEqual(await poll(42), { outcome: 'already_running' });
  assert.deepEqual(await api.auditEntries(), before);
  assert.deepEqual(await context.services.cases.externalRuns(id), runs);
  assert.deepEqual(await context.services.runs.ofCase(id), []);
  assert.deepEqual(await context.services.cases.actionsOf(id), []);
  assert.equal((await api.verify()).ok, true);
});

const repo = 'example/app';
const head = 'agent/filter';

async function beginExecution(proposal: Action) {
  assert.ok(proposal.policyVersion);
  if (proposal.status === 'queued') {
    const response = await api.inject({ method: 'POST', url: `/api/actions/${proposal.id}/approve`,
      payload: { revision: proposal.revision } }, 'approver');
    assert.equal(response.statusCode, 200, response.body);
  }
  const executing = await claimNextAction(context.pool, 300);
  assert.equal(executing?.action.id, proposal.id);
}

async function publish(id: string, token: string, externalRunId: string, number: number, mode: 'real' | 'simulated') {
  const proposal = await api.propose(token, id, {
    type: 'pr.open', externalRunId, target: { repo, head, base: 'main' },
    payload: { title: 'Date filter', body: 'Filter workouts by date', draft: true },
  });
  await beginExecution(proposal);
  await trackPullRequest(context.pool, id, proposal.id, {
    repo, head, number, headSha: 'a'.repeat(40), base: 'main', url: `https://example.test/pull/${number}`,
  }, SERVER);
  await completeAction(context.pool, proposal.id, { number }, mode);
  const pull = await findPullRequestByNumber(context.pool, repo, number);
  assert.ok(pull);
  return () => recordPullRequestEvents(context.pool, pull, [{
    externalId: 'merged', kind: 'merged', author: 'human', body: '', url: null, occurredAt: new Date(),
  }], SERVER);
}

test('a stale open ticket skips only the implementation that opened the merged PR, then a reopen can start once', async () => {
  const { id, token, poll, report } = await setup();
  const started = await poll(41);
  assert.equal(started.outcome, 'start');
  const merge = await publish(id, token, started.externalRunId, 7, 'real');
  await report(41, 'waiting');
  assert.deepEqual(await poll(42), { outcome: 'already_running' });
  await merge();
  assert.deepEqual(await poll(43), { outcome: 'already_completed' });
  await report(41, 'succeeded', 3);
  assert.deepEqual(await poll(44), { outcome: 'already_completed' });
  const skip = (await context.services.cases.externalRuns(id)).find(r => r.executionId === 'n8n:44');
  assert.equal(skip?.skipReason, 'already_completed');
  assert.equal(skip?.startedAt, null);
  assert.equal((await context.services.cases.actionsOf(id)).length, 1);
  assert.deepEqual(await context.services.verifications.ofCase(id), []);
  assert.deepEqual(await context.services.delivery.history(id), { separate: false, merged: { repo, number: 7 }, events: [] });
  const reopened = await Promise.all([poll(45, 2), poll(46, 2)]);
  assert.deepEqual(reopened.map(r => r.outcome).sort(), ['already_running', 'start']);
  assert.deepEqual(await poll(47), { outcome: 'already_completed' });
  assert.deepEqual(await poll(48, 2), { outcome: 'already_running' });
  const next = reopened.find(r => r.outcome === 'start');
  assert.ok(next);
  const proposal = await api.propose(token, id, { externalRunId: next.externalRunId });
  assert.equal(proposal.status, 'queued');
  assert.ok(proposal.policyVersion);
  assert.equal((await api.verify()).ok, true);
});

test('a planner summary, an unrelated merged PR and simulated publication or merge cannot finish this request', async () => {
  const { id, token, poll, report } = await setup();
  const started = await poll(41);
  assert.equal(started.outcome, 'start');
  await publish(id, token, started.externalRunId, 7, 'real');
  const simulated = await publish(id, token, started.externalRunId, 8, 'simulated');
  await simulated();
  const other = await claim(id, token, { step: 'documentation', executionId: 'n8n:50' });
  assert.equal(other.json().outcome, 'start');
  const unrelated = await publish(id, token, other.json().externalRunId, 9, 'real');
  await unrelated();
  assert.deepEqual((await claim(id, token, { step: 'documentation', executionId: 'n8n:51' })).json(),
    { outcome: 'already_completed' });
  const finish = await post(`/api/cases/${id}/external-runs`, token, {
    executionId: first.executionId, attempt: 1, sequence: 2, status: 'succeeded', reportedAgent: 'planner',
    details: { workflowId: first.workflowId, summary: 'PR 7 was merged and deployed' },
  });
  assert.equal(finish.statusCode, 200);
  assert.deepEqual(await poll(42), { outcome: 'needs_reconciliation' });
  const merge = await api.propose(token, id, {
    type: 'pr.merge', target: { repo, pr: 7, base: 'main', headSha: 'a'.repeat(40) },
  });
  await beginExecution(merge);
  await completeAction(context.pool, merge.id, { sha: 'b'.repeat(40) }, 'simulated');
  assert.deepEqual(await poll(43), { outcome: 'needs_reconciliation' });
  assert.deepEqual(await poll(44, 2), { outcome: 'needs_reconciliation' });
  await report(50, 'succeeded');
  assert.equal((await api.verify()).ok, true);
});

test('only a real merge result for the linked repository and number can stand in for the watcher', async () => {
  const { id, token, poll, report } = await setup();
  const started = await poll(41);
  assert.equal(started.outcome, 'start');
  await publish(id, token, started.externalRunId, 7, 'real');
  await report(41, 'succeeded');
  async function merge(repository: string, pr: number, sha: string) {
    const action = await api.propose(token, id, {
      type: 'pr.merge', target: { repo: repository, pr, base: 'main', headSha: 'a'.repeat(40) },
    });
    await beginExecution(action);
    await completeAction(context.pool, action.id, { sha, summary: 'Merged' }, 'real');
  }
  await merge('example/other', 7, 'b'.repeat(40));
  await merge(repo, 8, 'c'.repeat(40));
  await merge(repo, 7, 'no commit');
  assert.deepEqual(await poll(42), { outcome: 'needs_reconciliation' });
  assert.equal((await context.services.delivery.history(id)).merged, undefined);
  await merge(repo, 7, 'd'.repeat(40));
  assert.deepEqual(await poll(43), { outcome: 'already_completed' });
  assert.deepEqual((await context.services.delivery.history(id)).merged, { repo, number: 7 });
  assert.deepEqual((await context.services.cases.list())[0]?.delivery.merged, { repo, number: 7 });
  assert.equal((await findPullRequestByNumber(context.pool, repo, 7))?.state, 'open');
  assert.equal((await context.services.pullRequests.ofCase(id))[0]?.state, 'merged');
});

test('skipping the merged implementation leaves a failed deployment on the case', async () => {
  const { id, token, poll } = await setup();
  const started = await poll(41);
  assert.equal(started.outcome, 'start');
  const merge = await publish(id, token, started.externalRunId, 7, 'real');
  await merge();
  const release = { repo, pr: 7, commit: 'a'.repeat(40), artifact: 'sha256:' + 'b'.repeat(64), environment: 'staging' };
  for (const stage of ['tested', 'deployed', 'failed'] as const) {
    await recordDelivery(context.pool, id, { ...release, stage }, SERVER);
  }
  const history = await context.services.delivery.history(id);
  assert.equal(history.events.at(-1)?.stage, 'failed');
  assert.deepEqual(await poll(42), { outcome: 'already_completed' });
  assert.deepEqual(await context.services.delivery.history(id), history);
  assert.deepEqual((await context.services.cases.list())[0]?.delivery, history);
});

test('a halt prevents new claims while observation stays available', async () => {
  const { id, token, poll, report } = await setup();
  const admin = { type: 'human', id: 'admin' } as const;
  await context.services.switches.halt('Check the worker', admin);
  assert.equal((await claim(id, token)).statusCode, 409);
  await report(40, 'running', 1);
  await context.services.switches.resume(admin);
  assert.equal((await poll(41)).outcome, 'start');
  await context.services.switches.pauseAgent('worker', 'Investigate the last attempt', admin);
  assert.equal((await claim(id, token, { executionId: 'n8n:42' })).statusCode, 403);
});

test('a passive observation neither reserves work nor turns into a claim', async () => {
  const { id, token, poll, report } = await setup();
  await report(40, 'running', 1);
  assert.equal((await claim(id, token, { executionId: 'n8n:40' })).statusCode, 409);
  await report(40, 'succeeded');
  assert.equal((await poll(41)).outcome, 'start');
  assert.deepEqual(await poll(42, 2), { outcome: 'needs_reconciliation' });
  await report(41, 'failed');
  assert.deepEqual(await poll(43), { outcome: 'needs_reconciliation' });
  assert.equal((await poll(44, 2)).outcome, 'start');
  assert.deepEqual(await poll(45), { outcome: 'needs_reconciliation' });
  assert.equal((await context.services.cases.externalRuns(id)).find(r => r.executionId === 'n8n:40')?.claim, undefined);
});

test('a proposal still awaiting approval prevents a failed workflow from being replaced', async () => {
  const { id, token, poll, report } = await setup();
  const started = await poll(41);
  assert.equal(started.outcome, 'start');
  const pending = await api.propose(token, id, { externalRunId: started.externalRunId });
  assert.equal(pending.status, 'queued');
  await report(41, 'failed');
  assert.deepEqual(await poll(42, 2), { outcome: 'needs_reconciliation' });
  assert.equal((await context.services.actions.get(pending.id)).status, 'queued');
});

test('the credential owns the claim and neither the execution nor the revision can be reassigned', async () => {
  const { id, token, poll } = await setup();
  const other = await api.registerAgent('other');
  const second = await api.openCase('Another ticket');
  const before = (await api.auditEntries()).length;
  for (const who of ['anonymous', 'admin'] as const) {
    assert.equal((await api.inject({ method: 'POST', url: path(id), payload: first }, who)).statusCode, 401);
  }
  assert.equal((await claim(randomUUID(), token)).statusCode, 404);
  for (const invalid of [
    { reporterId: 'other' }, { tenantId: 'acme' }, { agentId: 'other' }, { caseId: second.id },
    { step: 'Another step' }, { step: 'ghp_' + 's'.repeat(36) }, { executionId: 'tt_' + 'x'.repeat(43) },
    { requestRevision: 0 }, { requestRevision: 1.5 }, { attempt: 0 }, { outcome: 'start' }, { merged: true },
  ]) {
    assert.equal((await claim(id, token, invalid)).statusCode, 400);
  }
  assert.equal((await api.auditEntries()).length, before);
  assert.equal((await poll(41)).outcome, 'start');
  assert.equal((await claim(id, other)).statusCode, 403);
  assert.equal((await claim(id, other, { executionId: 'n8n:42', requestRevision: 2 })).statusCode, 403);
  assert.deepEqual((await claim(id, other, { executionId: 'n8n:43' })).json(), { outcome: 'already_running' });
  assert.equal((await claim(second.id, token)).statusCode, 409);
  for (const changes of [{ step: 'revision' }, { workflowId: 'elsewhere' }, { requestRevision: 2 }, { attempt: 2 }]) {
    assert.equal((await claim(id, token, changes)).statusCode, 409);
  }
  assert.equal((await claim(second.id, token, { executionId: 'n8n:44' })).json().outcome, 'start');
  assert.equal((await api.verify()).ok, true);
});

test('a late failure stays in history and only the reopened attempt raises a current alert', async () => {
  const { id, token, poll, report } = await setup();
  const old = await poll(41);
  assert.equal(old.outcome, 'start');
  const merge = await publish(id, token, old.externalRunId, 17, 'real');
  await merge();
  const current = await poll(42, 2);
  assert.equal(current.outcome, 'start');
  await report(41, 'failed');
  assert.equal((await context.services.cases.externalRuns(id)).find(r => r.id === old.externalRunId)?.status, 'failed');
  const visible = async () => (await context.services.cases.list())[0]?.externalRuns.filter(r => r.status === 'failed');
  assert.deepEqual(await visible(), []);
  await report(42, 'failed');
  await report(42, 'failed');
  await report(41, 'failed');
  assert.deepEqual((await visible())?.map(r => r.id), [current.externalRunId]);
  assert.equal((await api.auditEntries()).filter(e => e.subject.id === current.externalRunId && e.payload.status === 'failed').length, 1);
});

test('only an administrator with the observed sequence can confirm a disconnected worker stopped without an effect', async () => {
  const { id, poll, report, token } = await setup();
  const started = await poll(41);
  assert.equal(started.outcome, 'start');
  assert.equal((await poll(42, 2)).outcome, 'needs_reconciliation');
  const confirm = (runId: string, sequence: number, role: 'admin' | 'approver' = 'admin') =>
    api.inject({ method: 'POST', url: `/api/cases/${id}/external-runs/${runId}/confirm-stopped`,
      payload: { sequence, evidence: 'Stopped the worker and checked the provider log. No write.' } }, role);
  assert.equal((await confirm(started.externalRunId, 1, 'approver')).statusCode, 403);
  await report(41, 'running');
  assert.equal((await confirm(started.externalRunId, 1)).statusCode, 409);
  assert.equal((await confirm(started.externalRunId, 2)).statusCode, 200);
  assert.equal((await confirm(started.externalRunId, 2)).statusCode, 409);
  assert.equal((await poll(43)).outcome, 'needs_reconciliation');
  const next = await poll(44, 2);
  assert.equal(next.outcome, 'start');
  await api.propose(token, id, { externalRunId: next.externalRunId });
  assert.equal((await confirm(next.externalRunId, 1)).statusCode, 409);
  const event = (await api.auditEntries()).find(entry => entry.eventType === 'external_run.reconciled');
  assert.deepEqual(event?.actor, { type: 'human', id: 'admin' });
  assert.equal((await api.verify()).ok, true);
});

for (const outcome of ['observed', 'absent'] as const) {
  test('a failed external step can advance only with a new revision and verified absence, recorded as ' + outcome, async () => {
    const { id, token, poll, report } = await setup();
    const start = await poll(41);
    assert.equal(start.outcome, 'start');
    const proposal = await api.propose(token, id, { externalRunId: start.externalRunId });
    await beginExecution(proposal);
    const failed = await failAction(context.pool, proposal.id, 'No receipt', true);
    await report(41, 'failed');
    assert.equal((await poll(42, 2)).outcome, 'needs_reconciliation');
    const result = await api.inject({ method: 'POST', url: '/api/actions/' + proposal.id + '/reconcile',
      payload: { attemptId: failed.execution?.attemptId, outcome, note: 'Checked the remote mail queue.' } });
    assert.equal(result.statusCode, 200);
    assert.equal((await poll(43)).outcome, 'needs_reconciliation');
    assert.equal((await poll(44, 2)).outcome, outcome === 'absent' ? 'start' : 'needs_reconciliation');
    assert.equal((await api.verify()).ok, true);
  });
}

test('only the proposer can recover a missed callback by action ID without proposing again', async () => {
  const { id, token } = await setup();
  const proposal = await api.propose(token, id);
  await beginExecution(proposal);
  await completeAction(context.pool, proposal.id, { receipt: 'written-once' }, 'real');
  const read = (key: string) => context.app.inject({ method: 'GET', url: `/api/actions/${proposal.id}/outcome`,
    headers: { authorization: 'Bearer ' + key } });
  assert.equal((await read(await api.registerAgent('other'))).statusCode, 403);
  const before = await api.auditEntries();
  for (let i = 0; i < 2; i++) {
    const response = await read(token);
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().status, 'executed');
    assert.deepEqual(response.json().result, { receipt: 'written-once' });
    assert.equal(response.json().payload, undefined);
  }
  assert.deepEqual(await api.auditEntries(), before);
});

test('reassigning or deleting a claimed case cannot discard its repeat protection', async () => {
  const { id, poll } = await setup();
  const by = { type: 'human', id: 'admin' } as const;
  await context.services.cases.updateLink(id, { externalRef: 'source:42' }, by);
  await poll(41);
  await assert.rejects(() => context.services.cases.updateLink(id, { externalRef: 'source:99' }, by), /repeat protection/);
  await assert.rejects(() => context.services.cases.delete(id, by), /repeat protection/);
  assert.equal((await context.services.cases.updateLink(id, { url: 'https://example.org/42' }, by)).externalRef, 'source:42');
  assert.equal((await poll(42)).outcome, 'already_running');

  // CLI recovery can explicitly discard a claimed test case with an audited reason while keeping the audit log intact.
  const cli = { type: 'system', id: 'cli' } as const;
  await assert.rejects(() => context.services.cases.delete(id, cli, { forceReason: '   ' }), /Give a reason/);
  const deleted = await context.services.cases.delete(id, cli, { forceReason: 'Discard synthetic test case' });
  assert.equal(deleted.discardedClaims, 1);
  assert.equal((await api.verify()).ok, true);
  const entries = await api.auditEntries();
  const deletion = entries.find((entry) => entry.eventType === 'case.deleted' && entry.caseId === id);
  assert.equal(deletion?.actor.type, 'system');
  assert.equal(deletion?.payload.forced, true);
  assert.equal(deletion?.payload.discardedClaims, 1);
  assert.equal(deletion?.payload.reason, 'Discard synthetic test case');
});
