import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Action, AgentRun, Case, IncidentDetail } from '@trimtab/core';
import { claimNextAction, completeAction, failAction, getAuditHead, listOutbox, recordOutboxEntry } from '@trimtab/db';
import { tablesWithText } from '@trimtab/db/testing';
import { DEFAULT_RUNNER_OPTIONS } from '../src/services/index.ts';
import { projectAccess } from '../src/services/project-access.ts';
import { apiClient, TEST_SETUP, useTestApp } from './helpers.ts';
import { ScriptedLauncher, testRole } from './scripted-launcher.ts';

const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-data-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));
const launcher = new ScriptedLauncher();
const repo = 'team/alpha';
const context = useTestApp({
  projectAccess: projectAccess(JSON.stringify({ default: {
    administrators: ['admin'], repositories: { [repo]: { users: { approver: 'approver' }, agents: ['writer'] } },
  } })),
  runner: { ...DEFAULT_RUNNER_OPTIONS, runsDir, launchers: [launcher], roles: new Map([['writer', testRole('writer')]]) },
});
const api = apiClient(context);
const token = 'tt_' + 'S'.repeat(43);
const card = '4532-0151-1283-0366';
const markers = [token, card, 'OPAQUE_FIXTURE'];
const sample = 'Public context ' + token + ' ' + card + ' password=OPAQUE_FIXTURE';

function checkClean(value: unknown) {
  const text = JSON.stringify(value);
  for (const marker of markers) assert.equal(text.includes(marker), false, 'prohibited value in response');
}

test('a project case keeps useful text while excluding credentials and financial data from storage, model input and evidence', async () => {
  const writer = await api.registerAgent('writer');
  const opened = await api.inject({ method: 'POST', url: '/api/cases', payload: { title: sample, description: sample } }, 'approver');
  assert.equal(opened.statusCode, 201);
  const item = opened.json<Case>();
  const path = '/api/cases/' + item.id;
  const note = await api.inject({ method: 'POST', url: path + '/notes', payload: { text: sample } }, 'approver');
  assert.equal(note.statusCode, 201);
  const check = await api.inject({ method: 'POST', url: path + '/verifications', payload: {
    kind: 'checks', status: 'passed', summary: sample, checks: [{ name: 'lint', status: 'passed', command: sample, output: sample }],
  } }, 'approver');
  assert.equal(check.statusCode, 201);
  const proposal = await api.propose(writer, item.id, { type: 'pr.comment', target: { repo, pr: 1 },
    payload: { body: card }, reason: sample, compensation: { details: sample } });
  assert.equal(proposal.status, 'rejected');
  launcher.script = async spec => {
    spec.onOutput?.('stdout', token.slice(0, 10));
    spec.onOutput?.('stdout', token.slice(10));
    spec.onOutput?.('stderr', sample);
    return { ok: false, error: 'x'.repeat(490) + token, result: sample, sessionId: token };
  };
  const start = await api.inject({ method: 'POST', url: path + '/runs', payload: { agentId: 'writer', task: sample } }, 'approver');
  assert.equal(start.statusCode, 201);
  const runId = start.json<AgentRun>().id;
  for (let i = 0; i < 200; i++) {
    if ((await context.services.runs.get(runId)).status === 'failed') break;
    await delay(10);
  }
  const run = await context.services.runs.get(runId);
  assert.equal(run.status, 'failed');
  assert.match(launcher.launches[0]?.prompt ?? '', /Public context/);
  const output = await api.inject({ method: 'GET', url: '/api/runs/' + runId + '/output' }, 'approver');
  assert.equal(output.statusCode, 200);
  const chunks = output.json<{ chunks: { text: string; stream: string }[] }>().chunks;
  assert.ok(chunks.length && chunks.every(c => c.stream === 'status'));
  const entries = await api.auditEntries();
  checkClean([item, note.json(), check.json(), proposal, run, launcher.launches[0]?.prompt, entries]);
  assert.ok(!JSON.stringify(entries).includes(token.slice(0, 10)), 'redact before truncating a diagnostic');
  for (const suffix of ['', '/messages', '/verifications', '/actions', '/runs']) {
    const response = await api.inject({ method: 'GET', url: path + suffix }, 'approver');
    assert.equal(response.statusCode, 200);
    checkClean(response.json());
  }
  assert.deepEqual(await tablesWithText(context.pool, markers), []);
  assert.equal((await api.verify()).ok, true);
});

test('unsafe references, evidence paths and opaque screenshots fail before a project write', async () => {
  const item = await api.openCase();
  const before = await getAuditHead(context.pool);
  const path = '/api/cases/' + item.id;
  for (const payload of [{ externalRef: token }, { url: 'https://example.test/work?token=OPAQUE_FIXTURE' }]) {
    const result = await api.inject({ method: 'PATCH', url: path, payload }, 'approver');
    assert.equal(result.statusCode, 400);
    checkClean(result.body);
  }
  for (const input of [{ touchedPaths: ['src/' + token] }, { previewUrl: 'https://user:OPAQUE_FIXTURE@example.test' },
    { screenshots: [{ label: 'Image', dataUrl: 'data:image/png;base64,AAAA' }] }]) {
    const result = await api.inject({ method: 'POST', url: path + '/verifications',
      payload: { kind: 'checks', status: 'passed', summary: 'Test checks', ...input } }, 'approver');
    assert.equal(result.statusCode, 400);
    checkClean(result.body);
  }
  await assert.rejects(context.services.contextPacks.publish({ name: 'notes', content: sample, description: 'Testing', by: TEST_SETUP }));
  assert.deepEqual(await getAuditHead(context.pool), before);
});

test('an allowed proposal and its edits keep the bodies available for review without duplicating them in the audit chain', async () => {
  const writer = await api.registerAgent('writer');
  const item = await api.openCase();
  const proposal = await api.propose(writer, item.id, { type: 'plan.propose', target: { case: item.id },
    payload: { summary: 'Proposal body fixture', plan: 'Check behavior' } });
  assert.equal(proposal.status, 'queued');
  const amended = await api.inject({ method: 'POST', url: '/api/actions/' + proposal.id + '/amend',
    payload: { payload: { ...proposal.payload, summary: 'Amended body fixture' }, comment: sample } }, 'approver');
  assert.equal(amended.statusCode, 200);
  const current = amended.json<Action>();
  assert.equal(current.amendment?.original.payload.summary, proposal.payload.summary);
  const rejected = await api.inject({ method: 'POST', url: '/api/actions/' + proposal.id + '/reject',
    payload: { revision: current.revision, comment: sample } }, 'admin');
  assert.equal(rejected.statusCode, 200);
  const log = await api.auditEntries();
  checkClean([current, rejected.json(), log]);
  assert.doesNotMatch(JSON.stringify(log), /body fixture/);
  assert.deepEqual(await tablesWithText(context.pool, markers), []);
  assert.equal((await api.verify()).ok, true);
});

test('connector responses and diagnostics are sanitized before storage and only their hashes enter the audit chain', async () => {
  const writer = await api.registerAgent('writer');
  const item = await api.openCase();
  for (const success of [true, false]) {
    const action = await api.propose(writer, item.id, { type: 'plan.propose', target: { case: item.id },
      payload: { summary: 'Plan for review', plan: 'Check behavior' } });
    const approval = await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/approve',
      payload: { revision: action.revision } });
    assert.equal(approval.statusCode, 200);
    const claimed = await claimNextAction(context.pool, 60, [], [action.type]);
    assert.equal(claimed?.action.id, action.id);
    if (success) {
      await recordOutboxEntry(context.pool, action, 'fixture', sample);
      const completed = await completeAction(context.pool, action.id, { summary: sample, nested: { password: 'OPAQUE_FIXTURE' } }, 'simulated');
      assert.match(String(completed.execution?.result?.summary), /Public context/);
      checkClean([completed, await listOutbox(context.pool)]);
    } else {
      const failed = await failAction(context.pool, action.id, sample);
      assert.match(failed.execution?.error ?? '', /Public context/);
      checkClean(failed);
    }
  }
  const entries = await api.auditEntries();
  assert.doesNotMatch(JSON.stringify(entries), /Public context/);
  assert.ok(entries.some(e => e.eventType === 'action.executed' && e.payload.resultSha256));
  assert.ok(entries.some(e => e.eventType === 'action.failed' && e.payload.errorSha256));
  assert.deepEqual(await tablesWithText(context.pool, markers), []);
  assert.equal((await api.verify()).ok, true);
});

test('incident exports use sanitized records and only a named administrator may generate a tenant report', async () => {
  await context.services.agents.register('writer', sample, TEST_SETUP);
  await context.services.switches.pauseAgent('writer', sample, TEST_SETUP);
  await context.services.policyVersions.activate({ source: readFileSync('policies/default.yaml', 'utf8'),
    reason: sample, by: TEST_SETUP, replaces: null });
  const item = await api.openCase();
  const result = await api.inject({ method: 'POST', url: '/api/incidents', payload: { title: sample, caseIds: [item.id] } });
  const path = '/api/incidents/' + result.json<IncidentDetail>().id;
  await api.inject({ method: 'POST', url: path + '/resolve', payload: { resolution: sample } });
  await api.inject({ method: 'POST', url: path + '/postmortem', payload: {
    summary: sample, impact: '', timeline: '', cause: sample, helped: '', hurt: '', followUps: sample,
  } });
  const date = new Date().toISOString().slice(0, 10);
  for (const format of ['json', 'html', 'pdf', 'md']) {
    const url = format === 'md' ? path + '/postmortem.md' : '/api/reports?from=' + date + '&to=' + date + '&format=' + format;
    assert.equal((await api.inject({ method: 'GET', url }, 'approver')).statusCode, 403);
    const file = await api.inject({ method: 'GET', url });
    assert.equal(file.statusCode, 200);
    assert.equal(file.headers['cache-control'], 'no-store');
    if (format === 'pdf') assert.match(file.body, /^%PDF/);
    else assert.match(file.body, /Public context/);
    checkClean(file.body);
  }
  const entries = await api.auditEntries();
  assert.equal(entries.filter(e => e.eventType === 'report.generated').length, 3);
  assert.deepEqual(await tablesWithText(context.pool, markers), []);
  assert.equal((await api.verify()).ok, true);
});
