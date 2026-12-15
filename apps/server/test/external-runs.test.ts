import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Case, CaseSummary, ExternalRun } from '@trimtab/core';
import { claimNextQueuedRun, createRun, interruptRunningRuns, listCases } from '@trimtab/db';
import { CaseService } from '../src/services/case-service.ts';
import { pipelineEventOf } from '../src/services/pipeline-events.ts';
import { hashToken, newToken } from '../src/services/secrets.ts';
import { apiClient, TEST_SETUP, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const start = { executionId: 'n8n:842', attempt: 1, sequence: 1, status: 'running' };
const editing = { ...start, sequence: 2, reportedAgent: 'implementer', stage: 'Editing' };
const path = (id: string) => `/api/cases/${id}/external-runs`;
const report = (id: string, token: string, payload: Record<string, unknown>) =>
  context.app.inject({ method: 'POST', url: path(id), headers: { authorization: `Bearer ${token}` }, payload });

async function activity(id: string) {
  const res = await api.inject({ method: 'GET', url: path(id) }, 'auditor');
  assert.equal(res.statusCode, 200, res.body);
  return res.json<ExternalRun[]>();
}

test('case history keeps agent changes and a decision without a comment across more than one audit page', async () => {
  const token = await api.registerAgent();
  const { id } = await api.openCase();
  const other = await api.openCase('Another ticket');
  const url = '/api/cases/' + id + '/history';
  assert.equal((await api.inject({ url }, 'anonymous')).statusCode, 401);
  const action = await api.propose(token, id);
  const initial = { ...start, reportedAgent: 'planner', stage: 'Planning', details: { summary: 'Internal summary' } };
  await report(id, token, initial);
  await report(other.id, token, { ...start, executionId: 'n8n:992', reportedAgent: 'other' });
  const result = await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/approve',
    payload: { revision: action.revision } }, 'approver');
  assert.equal(result.statusCode, 200, result.body);
  for (let sequence = 2; sequence <= 54; sequence++) {
    const response = await report(id, token, { ...editing, sequence });
    assert.equal(response.statusCode, 200, response.body);
  }
  await report(id, token, { ...editing, sequence: 55, stage: 'Checking' });
  await report(id, token, { ...start, sequence: 56, status: 'succeeded' });
  const response = await api.inject({ url }, 'auditor');
  assert.equal(response.statusCode, 200, response.body);
  const { events } = response.json<{ events: { kind: string; actor: { id: string }; agent?: string; stage?: string }[] }>();
  assert.deepEqual(events.map(event => event.kind), ['case.opened', 'action.proposed', 'external_run.reported', 'action.approved',
    'external_run.reported', 'external_run.reported', 'external_run.reported']);
  assert.equal(events[3]?.actor.id, result.json().decision.by.id);
  assert.deepEqual(events.filter(event => event.kind === 'external_run.reported').map(event => [event.agent, event.stage]),
    [['planner', 'Planning'], ['implementer', 'Editing'], ['implementer', 'Checking'], [null, null]]);
  assert.doesNotMatch(response.body, /Internal summary|n8n:992|prevHash/);
});

test('a worker can check compatibility and report bounded, redacted details without inventing costs', async () => {
  const token = await api.registerAgent('worker');
  const url = '/api/external-runs/capabilities';
  assert.equal((await context.app.inject({ url })).statusCode, 401);
  const capabilities = await context.app.inject({ url, headers: { authorization: `Bearer ${token}` } });
  assert.deepEqual(capabilities.json(), { version: 2, reporterId: 'worker', stepClaims: 1, workerCommands: 1, proposalKeys: 1 });
  const { id } = await api.openCase();
  const secret = 'ghp_' + 's'.repeat(36);
  const details = { runtime: 'codex', model: 'test-1', durationMs: 2050, workflowId: 'abc-12', summary: secret };
  const first = await report(id, token, { ...start, details });
  assert.equal(first.statusCode, 200, first.body);
  const [run] = await activity(id);
  assert.equal(first.json().id, run?.id);
  assert.deepEqual(run?.details, { ...details, summary: '[redacted]' });
  assert.equal(run?.executionUrl, undefined);
  assert.equal((await report(id, token, { ...start, details })).json().id, run?.id);
  assert.equal((await report(id, token, { ...start, details: { ...details, costUsd: 0 } })).statusCode, 409);
  for (const invalid of [{ costUsd: -1 }, { durationMs: -1 }, { workflowId: '../x' }, { url: 'https://other.invalid' }]) {
    assert.equal((await report(id, token, { ...editing, details: invalid })).statusCode, 400);
  }
  const next = { ...details, summary: 'x'.repeat(600), costUsd: 0 };
  assert.equal((await report(id, token, { ...editing, details: { ...next, workflowId: 'other' } })).statusCode, 409);
  assert.equal((await report(id, token, { ...editing, details: next })).statusCode, 200);
  assert.deepEqual((await activity(id))[0]?.details, { ...next, summary: 'x'.repeat(500) });
  assert.equal(JSON.stringify(await api.auditEntries()).includes(secret), false);
});

test('external summaries are scanned before the display limit and before verification storage', async () => {
  const token = await api.registerAgent('worker');
  const { id } = await api.openCase();
  const summary = 'x'.repeat(490) + ' Bearer ' + 's'.repeat(32);
  const response = await report(id, token, { ...start, details: { summary } });
  assert.equal(response.statusCode, 200);
  assert.equal((await activity(id))[0]?.details?.summary, '[redacted]');
  const payload = { externalRunId: response.json().id, kind: 'checks', status: 'failed', summary: 'Contact person@example.org' };
  const url = `/api/cases/${id}/verifications`;
  assert.equal((await api.inject({ method: 'POST', url, payload }, 'approver')).statusCode, 403);
  const check = await context.app.inject({ method: 'POST', url, payload, headers: { authorization: `Bearer ${token}` } });
  assert.equal(check.statusCode, 201);
  assert.equal(check.json().summary, '[redacted]');
  assert.equal(JSON.stringify(await api.auditEntries()).includes('Bearer s'), false);
  assert.equal((await activity(id))[0]?.status, 'running');
});

test('a check and proposal can only link to the same reporter’s active attempt on this case', async () => {
  const token = await api.registerAgent('worker');
  const other = await api.registerAgent('other');
  const { id } = await api.openCase();
  const second = await api.openCase('Another ticket');
  const externalRunId = (await report(id, token, start)).json().id as string;
  assert.ok(externalRunId);
  const check = (caseId: string, credential: string) => context.app.inject({
    method: 'POST', url: `/api/cases/${caseId}/verifications`, headers: { authorization: `Bearer ${credential}` },
    payload: { externalRunId, kind: 'checks', status: 'passed', summary: 'Worker checks passed' },
  });
  const propose = (caseId: string, credential: string) =>
    api.proposeRaw(credential, api.actionBody(caseId, { externalRunId }));
  for (const write of [check, propose]) {
    assert.equal((await write(id, other)).statusCode, 403);
    assert.equal((await write(second.id, token)).statusCode, 403);
  }
  const evidence = await check(id, token);
  assert.equal(evidence.statusCode, 201, evidence.body);
  const action = await api.propose(token, id, { externalRunId });
  const history = await context.services.cases.history(id);
  assert.equal(history.events.find(event => event.subjectId === action.id)?.externalRunId, externalRunId);
  await report(id, token, { ...editing, status: 'succeeded' });
  assert.equal((await check(id, token)).statusCode, 409);
  assert.equal((await propose(id, token)).statusCode, 409);
  await report(id, token, { ...start, attempt: 2 });
  const [retry, first] = await activity(id);
  assert.deepEqual(first?.actionIds, [action.id]);
  assert.deepEqual(first?.verificationIds, [evidence.json().id]);
  assert.deepEqual(retry?.verificationIds, []);
  assert.deepEqual(retry?.actionIds, []);
  assert.equal((await api.auditEntries()).filter(e => e.payload.externalRunId === externalRunId).length, 2);
  assert.equal((await api.verify()).ok, true);
});

async function managedPlanner(caseId: string) {
  await api.registerAgent('planner');
  await createRun(context.pool, {
    agentId: 'planner', caseId, task: 'Plan the date filter', startedBy: TEST_SETUP,
    workspace: null, runtime: 'codex', model: null,
  });
  const token = newToken('ttr_');
  await claimNextQueuedRun(context.pool, { hash: hashToken(token), expiresAt: new Date(Date.now() + 60000) });
  return token;
}

test('a running row without a local controller is unconfirmed on both the case and work list', async () => {
  const { id } = await api.openCase();
  await managedPlanner(id);
  const list = (await api.inject({ url: '/api/cases' }, 'auditor')).json();
  const detail = (await api.inject({ url: '/api/cases/' + id + '/runs' }, 'auditor')).json();
  assert.equal(detail[0].status, 'running');
  assert.equal(detail[0].runnerState, 'unconfirmed');
  assert.equal(list[0].latestRun.runnerState, 'unconfirmed');
  assert.deepEqual(list[0].latestRun.startedBy, TEST_SETUP);
  assert.equal(list[0].latestRun.trigger, null);
  await interruptRunningRuns(context.pool);
  const fresh = (await api.inject({ url: '/api/cases/' + id + '/runs' }, 'auditor')).json();
  assert.equal(fresh[0].status, 'interrupted');
  assert.equal(fresh[0].runnerState, undefined);
});

test('one ticket shows a confirmed external implementer after an interrupted planner without launching another job', async () => {
  const token = await api.registerAgent('ticket-worker');
  const open = () => context.app.inject({
    method: 'POST', url: '/api/cases', headers: { authorization: `Bearer ${token}` },
    payload: { title: 'Add a date filter', externalRef: 'clickup:FIT-43' },
  });
  const opened = await open();
  assert.equal(opened.statusCode, 201);
  const { id } = opened.json<Case>();
  await managedPlanner(id);
  await interruptRunningRuns(context.pool);
  assert.deepEqual(await activity(id), []);
  const reused = await open();
  assert.equal(reused.statusCode, 200);
  assert.equal(reused.json<Case>().id, id);

  const starts = await Promise.all([report(id, token, start), report(id, token, start)]);
  assert.deepEqual(starts.map(res => res.json().recorded).sort(), [false, true]);
  const [workflow] = await activity(id);
  assert.ok(workflow?.startedAt);
  assert.equal(workflow.reportedAgent, null, 'the workflow cannot identify an agent by starting');
  assert.equal(workflow.lastConfirmedAt, workflow.startedAt);
  assert.equal((await report(id, token, editing)).json().recorded, true);
  const [run] = await activity(id);
  assert.deepEqual(run, { ...workflow, ...editing, lastConfirmedAt: run?.lastConfirmedAt });
  assert.ok(run && run.lastConfirmedAt >= workflow.lastConfirmedAt);
  assert.equal(run.reporterId, 'ticket-worker');
  assert.equal(run.caseId, id);
  assert.equal((await report(id, token, editing)).json().recorded, false);
  assert.equal((await report(id, token, start)).json().recorded, false);
  assert.deepEqual(await activity(id), [run], 'replays cannot refresh the confirmation');
  assert.deepEqual((await context.services.runs.ofCase(id)).map(r => r.status), ['interrupted']);
  assert.deepEqual(await context.services.cases.actionsOf(id), []);
  const entries = (await api.auditEntries()).filter(e => e.subject.type === 'external_run');
  assert.equal(entries.length, 2);
  for (const entry of entries) {
    assert.deepEqual(entry.actor, { type: 'agent', id: 'ticket-worker' });
    assert.equal(entry.subject.id, run.id);
    assert.equal(entry.caseId, id);
    assert.equal(await pipelineEventOf(context.pool, entry), null);
  }
  assert.equal(entries.at(-1)?.payload.reportedAgent, 'implementer');
  assert.equal((await api.verify()).ok, true);
});

test('case summaries follow both workers past the page limit and only fresh activity moves a case', async () => {
  const token = await api.registerAgent('worker');
  const { id } = await api.openCase();
  await managedPlanner(id);
  const details = { workflowId: 'ticket', runtime: 'codex', model: 'test-model', summary: 'Only in run history' };
  await report(id, token, { ...start, details });
  const other = await api.openCase('More recent');
  assert.deepEqual((await listCases(context.pool, 1)).map(c => c.id), [other.id, id]);
  await report(id, token, { ...editing, details });
  const second = { ...start, executionId: 'n8n:843' };
  await report(id, token, second);
  const wait = await report(id, token, { ...second, sequence: 2, status: 'waiting', stage: 'Approval' });
  assert.equal(wait.statusCode, 200, wait.body);
  await api.propose(token, id);
  const cases = (await api.inject({ method: 'GET', url: '/api/cases' }, 'auditor')).json<CaseSummary[]>();
  const current = cases[0];
  assert.equal(current?.id, id);
  assert.equal(current.latestRun?.status, 'running');
  assert.equal(current.latestRun.runtime, 'codex');
  assert.equal(current.latestRun.model, null);
  assert.deepEqual(current.externalRuns[1]?.details, { workflowId: 'ticket', runtime: 'codex', model: 'test-model' });
  assert.ok(current.latestRun.startedAt);
  assert.equal(current.queuedCount, 1);
  assert.deepEqual(current.externalRuns.map(r => [r.reporterId, r.reportedAgent, r.status, r.stage]), [
    ['worker', null, 'waiting', 'Approval'], ['worker', 'implementer', 'running', 'Editing'],
  ]);
  assert.doesNotMatch(JSON.stringify(current), /Only in run history|Plan the date filter/);
  const service = new CaseService(context.pool, 'https://workflows.example.org');
  assert.equal((await service.list())[0]?.externalRuns[1]?.executionUrl,
    'https://workflows.example.org/workflow/ticket/executions/842');
  await interruptRunningRuns(context.pool);
  const newer = await api.openCase('Newer');
  await report(id, token, { ...editing, details });
  assert.equal((await service.list())[0]?.id, newer.id);
  await report(id, token, { ...editing, details, sequence: 3, status: 'failed' });
  const [failed] = await service.list();
  assert.equal(failed?.id, id);
  assert.equal(failed.lastActivityAt, (await activity(id))[0]?.lastConfirmedAt);
  assert.equal(failed.externalRuns[0]?.lastConfirmedAt, failed.lastActivityAt);
  await api.openCase('Most recent');
  for (let i = 0; i < 11; i++) {
    const skip = await report(id, token, { ...start, executionId: 'poll:' + i, status: 'skipped', skipReason: 'already_completed' });
    assert.equal(skip.statusCode, 200, skip.body);
  }
  assert.deepEqual((await service.list())[1], failed);
  assert.ok((await activity(id)).some(run => run.status === 'failed'));
  const cockpit = await api.inject({ method: 'GET', url: '/api/cockpit' }, 'auditor');
  assert.deepEqual(cockpit.json().recentExternalRuns.map((r: ExternalRun) => r.status), ['failed']);
});

test('waiting, resuming, failing and retrying preserve distinct attempts and terminal outcomes', async () => {
  const token = await api.registerAgent('workflow');
  const { id } = await api.openCase();
  assert.equal((await report(id, token, editing)).statusCode, 409);
  for (const update of [
    start, editing, { ...start, sequence: 3, status: 'waiting', stage: 'Approval' },
    { ...editing, sequence: 4 }, { ...editing, sequence: 5, status: 'failed' },
  ]) {
    const result = await report(id, token, update);
    assert.equal(result.json().recorded, true, result.body);
    assert.equal((await activity(id))[0]?.status, update.status);
  }
  assert.equal((await report(id, token, { ...editing, sequence: 6 })).statusCode, 409);
  assert.equal((await report(id, token, { ...start, attempt: 2 })).json().recorded, true);
  assert.equal((await report(id, token, { ...editing, attempt: 2, status: 'succeeded' })).json().recorded, true);
  assert.equal((await report(id, token, start)).json().recorded, false);
  const runs = await activity(id);
  assert.deepEqual(runs.map(r => [r.attempt, r.status]), [[2, 'succeeded'], [1, 'failed']]);
  assert.notEqual(runs[0]?.id, runs[1]?.id);
  assert.equal((await context.services.cases.get(id)).status, 'open');
  assert.deepEqual(await context.services.verifications.ofCase(id), []);
});

test('a skipped poll records its reason without starting a worker or supplying evidence', async () => {
  const token = await api.registerAgent('workflow');
  const { id } = await api.openCase();
  const skipped = { ...start, status: 'skipped', skipReason: 'already_completed' };
  assert.equal((await report(id, token, { ...start, status: 'skipped' })).statusCode, 400);
  assert.equal((await report(id, token, { ...skipped, reportedAgent: 'implementer' })).statusCode, 400);
  assert.equal((await report(id, token, skipped)).json().recorded, true);
  assert.equal((await report(id, token, skipped)).json().recorded, false);
  const [run] = await activity(id);
  assert.equal(run?.startedAt, null);
  assert.equal(run?.reportedAgent, null);
  assert.equal(run?.skipReason, 'already_completed');
  assert.equal((await context.services.cases.get(id)).status, 'open');
  assert.deepEqual(await context.services.verifications.ofCase(id), []);
  assert.deepEqual(await context.services.delivery.history(id), { separate: false, events: [] });
  assert.deepEqual(await context.services.runs.ofCase(id), []);
  const entries = (await api.auditEntries()).filter(e => e.subject.type === 'external_run');
  assert.equal(entries.length, 1);
  assert.equal(entries[0]?.payload.skipReason, 'already_completed');
});

test('only the authenticated external reporter can update its execution on the original case', async () => {
  const owner = await api.registerAgent('worker');
  const other = await api.registerAgent('other');
  const { id } = await api.openCase();
  const second = await api.openCase('Another ticket');
  const managed = await managedPlanner(id);
  const before = (await api.auditEntries()).length;
  assert.equal((await api.inject({ method: 'GET', url: path(id) }, 'anonymous')).statusCode, 401);
  assert.equal((await api.inject({ method: 'POST', url: path(id), payload: start })).statusCode, 401);
  assert.equal((await report(id, managed, start)).statusCode, 403);
  const claim = await context.app.inject({
    method: 'POST', url: `/api/cases/${id}/external-claims`, headers: { authorization: `Bearer ${managed}` },
    payload: { executionId: start.executionId, attempt: 1, step: 'implementation', requestRevision: 1 },
  });
  assert.equal(claim.statusCode, 403);
  const selection = await context.app.inject({
    method: 'POST', url: '/api/external-claims/select', headers: { authorization: `Bearer ${managed}` },
    payload: { step: 'implementation', candidates: [{ externalRef: 'ticket:42', requestRevision: 1 }] },
  });
  assert.equal(selection.statusCode, 403);
  assert.equal((await report(randomUUID(), owner, start)).statusCode, 404);
  for (const extra of [
    { actor: 'admin' }, { reporterId: 'other' }, { tenantId: 'acme' }, { agentId: 'other' }, { caseId: second.id },
    { lastConfirmedAt: '2026-01-01' }, { skipReason: 'already_completed' }, { status: 'approved' },
    { attempt: 0 }, { sequence: 0 }, { stage: 'x'.repeat(200) }, { stage: 'ghp_' + 'x'.repeat(36) },
  ]) {
    assert.equal((await report(id, owner, { ...start, ...extra })).statusCode, 400);
  }
  assert.equal((await report(id, owner, start)).json().recorded, true);
  assert.equal((await report(id, other, start)).statusCode, 403);
  assert.equal((await report(id, other, editing)).statusCode, 403);
  assert.equal((await report(id, other, { ...start, attempt: 2 })).statusCode, 403);
  assert.equal((await report(second.id, owner, editing)).statusCode, 409);
  assert.equal((await report(id, owner, { ...start, stage: 'Changed' })).statusCode, 409);
  assert.deepEqual(await activity(second.id), []);
  assert.equal((await api.auditEntries()).length, before + 1);
});
