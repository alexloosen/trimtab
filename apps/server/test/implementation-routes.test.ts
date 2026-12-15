import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action, CaseHistory, ExternalRun, ExternalRunReport, StepClaimResult, WorkerCommand } from '@trimtab/core';
import { buildApp } from '../src/app.ts';
import type { Services } from '../src/services/index.ts';
import { apiClient, useTestApp } from './helpers.ts';
import { change, interceptDelivery, options, origin, policy, ticket } from './implementation-fixture.ts';

type Route = 'n8n' | 'direct';
type Grant = { caseId: string; executionId: string; externalRunId: string };
type Receipt = Pick<Action, 'id' | 'status'>;
type Outcome = {
  event: 'finished' | 'pending';
  actionId: string;
  status: Action['status'];
  result: { prNumber?: number; prUrl: string; mergeCommit?: string } | null;
};
const step = 'implementation';
const reporter = 'implementer';
const attempt = (run: Grant) => '/cases/' + run.caseId + '/external-runs/' + run.externalRunId;
let services: Services;
const server = {
  ...options,
  async onReady(instance: Services) {
    services = instance;
    await instance.callbacks.runOnce();
  },
};
const context = useTestApp(server);
const api = apiClient(context);

async function restart() {
  await context.app.close();
  context.app = buildApp({ pool: context.pool, ...server });
  await context.app.ready();
}

async function operator<T>(url: string, payload: Record<string, unknown>, role: 'approver' | 'admin' = 'approver') {
  const response = await api.inject({ method: 'POST', url: '/api' + url, payload }, role);
  assert.equal(response.statusCode, 200, response.body);
  return response.json<T>();
}

async function approve(id: string, role: 'approver' | 'admin') {
  const approved = await operator<Action>('/actions/' + id + '/approve', { revision: 1 }, role);
  assert.equal(approved.status, 'approved');
  assert.equal(approved.policyVersion, policy.version);
}

async function execute(id: string) {
  const action = await services.execution.runOnce();
  assert.equal(action?.id, id);
  assert.equal(action?.status, 'executed', action?.execution?.error ?? '');
  assert.equal(action.policyVersion, policy.version);
}

// Replay the scheduler's API contract without importing an installation's workflow or credentials.
// The bridge hands off to the parent at sequence 1,000,000. The direct worker keeps one stream.
function worker(route: Route, token: string) {
  const direct = route === 'direct';
  const workflowId = direct ? undefined : 'implementation';
  const headers = { authorization: 'Bearer ' + token, ...(direct && { 'x-trimtab-worker': 'default/' + reporter }) };
  const source = {
    scheduler: route, trigger: 'schedule', intervalMinutes: 5, queue: 'Candidates',
    worker: direct ? 'Direct worker' : 'Ticket bridge', requiredLabel: 'user-approved',
    excludedLabels: ['agent-implementation', 'agent-pr-open', 'agent-error'],
  };
  async function send<T>(path: string, payload?: Record<string, unknown>, expected = 200) {
    const response = await context.app.inject({ method: payload ? 'POST' : 'GET', url: '/api' + path, headers, payload });
    assert.equal(response.statusCode, expected, path + ' ' + response.body);
    return response.json<T>();
  }
  async function select(requestRevision: number) {
    const result = await send<{ reporterId: string; selected: number | null }>('/external-claims/select', {
      step, candidates: [{ externalRef: ticket.externalRef, requestRevision }],
    });
    assert.equal(result.reporterId, reporter);
    return result.selected;
  }
  async function claim(poll: number, requestRevision: number, first = false) {
    const { id } = await send<{ id: string }>('/cases?includeAssignment=true', ticket, first ? 201 : 200);
    const executionId = route + ':' + poll;
    const result = await send<StepClaimResult>('/cases/' + id + '/external-claims', {
      step, requestRevision, executionId, workflowId, attempt: 1, source, controls: { stop: true },
    });
    return { ...result, caseId: id, executionId };
  }
  async function report(run: Grant, sequence: number, stage: string, status: ExternalRunReport['status'], handoff = false) {
    const response = await send<{ recorded: boolean; id: string; command?: WorkerCommand }>('/cases/' + run.caseId + '/external-runs', {
      executionId: run.executionId, attempt: 1, sequence, stage, status,
      details: { workflowId, runtime: 'codex', model: 'test' },
      ...(stage === 'Editing' && { reportedAgent: reporter }),
      ...(direct && { externalRunId: run.externalRunId }), ...(handoff && { handoff: true }),
    });
    assert.equal(response.recorded, true);
    assert.equal(response.id, run.externalRunId);
    return response;
  }
  async function propose(run: Grant, publication?: NonNullable<Outcome['result']>) {
    const { repo, branch, taskId, commit } = change;
    const type = publication ? 'github.pr.merge' : 'github.pr.publish';
    const body = {
      caseId: run.caseId, externalRunId: run.externalRunId, type,
      target: { repo, branch, taskId, ...(publication && { pr: publication.prNumber }) },
      payload: { commit, title: ticket.title, draft: false, ...(publication
        ? { url: publication.prUrl, summary: 'Checks passed' }
        : { body: 'Filter workouts by date', planUrl: null }) },
      reason: publication ? 'Merge the reviewed change' : 'Open the change for review',
    };
    if (!direct) {
      const callbackUrl = origin + '/resume/' + run.executionId.slice(4);
      return send<Receipt>('/actions', { ...body, callbackUrl }, 201);
    }
    // Drop the first response. Only the keyed client can safely repeat the original request.
    const submit = () => send<Receipt>('/actions', { ...body, proposalKey: type });
    const original = await submit();
    const recovered = await submit();
    assert.deepEqual(recovered, original);
    return recovered;
  }
  async function outcome(id: string) {
    const read = () => send<Outcome>('/actions/' + id + '/outcome');
    const receipt = await read();
    assert.equal(receipt.actionId, id);
    assert.equal(receipt.event, 'finished');
    assert.equal(receipt.status, 'executed');
    assert.deepEqual(await read(), receipt);
    assert.ok(receipt.result);
    return receipt.result;
  }
  return { send, select, claim, report, propose, outcome, parentSequence: direct ? 4 : 1_000_000 };
}

type Client = ReturnType<typeof worker>;

async function recoverLostGrant(client: Client) {
  assert.equal(await client.select(1), 0);
  const first = await client.claim(1, 1, true);
  assert.equal(first.outcome, 'start');
  // The worker disappeared after the grant. Silence cannot release this revision.
  await restart();
  assert.equal((await client.claim(2, 1)).outcome, 'already_running');
  assert.equal(await client.select(2), null);
  await operator(attempt(first) + '/confirm-stopped', {
    sequence: 1, evidence: 'The test worker exited and the destination has no write.',
  }, 'admin');
  assert.equal(await client.select(1), null);
  return first.caseId;
}

async function holdAndResume(client: Client, path: string) {
  // A poll already selected the next revision when the operator placed a hold.
  assert.equal(await client.select(2), 0);
  const holdStart = performance.now();
  await operator(path + '/step-control', { step, held: true, version: 0, reason: 'Inspect the interruption' });
  assert.equal((await client.claim(3, 2)).outcome, 'needs_reconciliation');
  const holdMs = performance.now() - holdStart;
  await restart();
  assert.equal(await client.select(2), null);
  await operator(path + '/step-control', { step, held: false, version: 1, reason: 'Source request checked' });
  assert.deepEqual(await Promise.all([client.select(2), client.select(2)]), [0, 0]);
  const polls = await Promise.all([client.claim(4, 2), client.claim(5, 2)]);
  assert.deepEqual(polls.map(p => p.outcome).sort(), ['already_running', 'start']);
  const second = polls.find(p => p.outcome === 'start');
  assert.ok(second);
  return { winner: second, holdMs };
}

async function stopAtCheckpoint(client: Client, run: Grant) {
  await client.report(run, 2, 'Editing', 'running');
  const stopStart = performance.now();
  const stop = await operator<Action>(attempt(run) + '/commands', { kind: 'stop', reason: 'Wrong build selected' });
  assert.equal(stop.status, 'queued');
  await approve(stop.id, 'admin');
  await execute(stop.id);
  const { command } = await client.report(run, 3, 'Preparing changes', 'running');
  assert.equal(command?.kind, 'stop');
  assert.equal(command.runId, run.externalRunId);
  assert.equal(command.actionId, stop.id);
  for (const status of ['acknowledged', 'confirmed']) {
    await client.send(attempt(run) + '/receipt', { actionId: command.actionId, status });
  }
  const stopMs = performance.now() - stopStart;
  assert.equal(await client.select(2), null);
  return { stopId: stop.id, stopMs };
}

async function publishAndMerge(client: Client, caseId: string, deliveries: string[]) {
  assert.equal(await client.select(3), 0);
  const run = await client.claim(6, 3);
  assert.equal(run.outcome, 'start');
  assert.equal(run.caseId, caseId);
  await client.report(run, 2, 'Editing', 'running');
  await client.send('/cases/' + caseId + '/verifications', {
    externalRunId: run.externalRunId, kind: 'checks', status: 'passed', headSha: change.commit,
    summary: 'Date filter passed', checks: [{ name: 'Date filter', status: 'passed' }],
  }, 201);
  const handoff = await client.report(run, 3, 'Preparing proposal', 'running', true);
  assert.equal(handoff.command, undefined);
  const sequence = client.parentSequence;
  const publish = await client.propose(run);
  assert.equal(publish.status, 'approved');
  await client.report(run, sequence, 'Publication', 'waiting');
  await execute(publish.id);
  await services.callbacks.runOnce();
  const published = await client.outcome(publish.id);
  assert.equal(published.prNumber, 7);
  await client.report(run, sequence + 1, 'Publication', 'running');
  const merge = await client.propose(run, published);
  assert.equal(merge.status, 'queued');
  await client.report(run, sequence + 2, 'Merge', 'waiting');
  // Rebuild the app while a human decision is outstanding. No callback is used to resume.
  await restart();
  assert.equal(await services.execution.runOnce(), null);
  assert.deepEqual(deliveries, [publish.id]);
  assert.equal(await client.select(4), null);
  const pending = await client.send<Outcome>('/actions/' + merge.id + '/outcome');
  assert.equal(pending.event, 'pending');
  assert.equal(pending.actionId, merge.id);
  await approve(merge.id, 'approver');
  await execute(merge.id);
  await services.callbacks.runOnce();
  assert.equal((await client.outcome(merge.id)).mergeCommit, 'c'.repeat(40));
  await client.report(run, sequence + 3, 'Merge', 'succeeded');
  assert.equal(await client.select(3), null);
  assert.equal((await client.claim(7, 3)).outcome, 'already_completed');
  assert.equal(await services.execution.runOnce(), null);
  assert.deepEqual(deliveries, [publish.id, merge.id]);
  return { run, mergeId: merge.id };
}

async function checkEvidence(route: Route, run: Grant, stopId: string, mergeId: string, deliveries: string[]) {
  const path = '/api/cases/' + run.caseId;
  const history = (await api.inject({ url: path + '/history' }, 'auditor')).json<CaseHistory>();
  const starts = history.events.filter(e => e.source);
  assert.deepEqual(starts.map(e => e.requestRevision), [1, 2, 3]);
  assert.ok(starts.every(e => e.actor.type === 'agent' && e.actor.id === reporter && e.source?.scheduler === route));
  assert.ok(starts.every(e => e.source?.requiredLabel === 'user-approved'));
  assert.ok(history.events.some(e => e.kind === 'external_run.reconciled' && e.actor.id === 'admin'));
  assert.deepEqual(history.events.filter(e => e.externalRunId === run.externalRunId).map(e => e.subjectId), deliveries);
  assert.deepEqual(history.events.filter(e => e.kind === 'action.approved' && e.actor.type === 'human')
    .map(e => [e.subjectId, e.actor.id]), [[stopId, 'admin'], [mergeId, 'approver']]);
  const runs = (await api.inject({ url: path + '/external-runs' }, 'auditor')).json<ExternalRun[]>();
  assert.equal(runs.find(r => r.claim?.requestRevision === 2 && r.claim.outcome === 'start')?.control?.stop?.state, 'confirmed');
  const completed = runs.find(r => r.id === run.externalRunId);
  assert.equal(completed?.status, 'succeeded');
  if (route === 'n8n') assert.equal(completed.executionUrl, origin + '/workflow/implementation/executions/6');
  else assert.equal(completed.executionUrl, undefined);
  assert.deepEqual(completed.actionIds, deliveries);
  assert.equal(completed.verificationIds.length, 1);
  assert.equal((await services.cases.list()).length, 1);
  const audit = await api.auditEntries();
  const evaluations = audit.filter(e => e.eventType === 'action.evaluated');
  assert.deepEqual(evaluations.map(e => e.subject.id), [stopId, ...deliveries]);
  assert.ok(evaluations.every(e => e.policyVersion === policy.version));
  assert.equal((await api.verify()).ok, true);
}

for (const route of ['n8n', 'direct'] as const) {
  test(route + ' replay recovers a lost grant, stops one revision and merges the next exactly once', async t => {
    const { deliveries, callbacks } = interceptDelivery(t);
    const client = worker(route, await api.registerAgent(reporter));
    const capabilities = await client.send<Record<string, unknown>>('/external-runs/capabilities');
    assert.equal(capabilities.version, 2);
    assert.equal(capabilities.reporterId, reporter);
    assert.equal(capabilities.stepClaims, 1);
    assert.equal(capabilities.workerCommands, 1);
    if (route === 'direct') assert.equal(capabilities.proposalKeys, 1);

    const caseId = await recoverLostGrant(client);
    const { winner, holdMs } = await holdAndResume(client, '/cases/' + caseId);
    const { stopId, stopMs } = await stopAtCheckpoint(client, winner);
    assert.deepEqual(deliveries, []);
    const { run, mergeId } = await publishAndMerge(client, caseId, deliveries);
    assert.deepEqual(callbacks, route === 'n8n' ? deliveries : []);
    await checkEvidence(route, run, stopId, mergeId, deliveries);
    t.diagnostic(JSON.stringify({ route, holdMs: Math.round(holdMs), stopMs: Math.round(stopMs),
      callbacks: callbacks.length, deliveries: deliveries.length }));
  });
}
