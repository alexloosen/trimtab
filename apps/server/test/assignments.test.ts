import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import type { AgentRun, AuditEntry } from '@trimtab/core';
import type { Policy } from '@trimtab/policy';
import { createServices, DEFAULT_RUNNER_OPTIONS, type RunnerOptions } from '../src/services/index.ts';
import { apiClient, fixedPolicy, TEST_SETUP, useTestApp } from './helpers.ts';
import { ScriptedLauncher, testRole } from './scripted-launcher.ts';

// A server with Claude Code and Codex, but not Gemini CLI (ADR 0028).
const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-assignments-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));
const claude = new ScriptedLauncher('claude-code');
const codex = new ScriptedLauncher('codex');
const RUNNER: RunnerOptions = {
  ...DEFAULT_RUNNER_OPTIONS,
  launchers: [claude, codex],
  roles: new Map([
    ['clarifier', testRole('clarifier')],
    ['planner', testRole('planner', { model: 'opus' })],
  ]),
  runsDir,
  concurrency: 1,
  onError: (error) => assert.fail(String(error)),
};
const context = useTestApp({ runner: RUNNER });
const api = apiClient(context);

interface RunnerView {
  runtimes: { id: string; name: string; available: boolean }[];
  roles: { id: string; defaults: { runtime: string; model: string | null }; assignment: { runtime: string; model: string | null; assigned: unknown } }[];
}

let caseId: string;
beforeEach(async () => {
  for (const launcher of [claude, codex]) {
    launcher.launches.length = 0;
    launcher.script = async () => ({ result: 'Done.' });
  }
  await api.registerAgent('clarifier');
  await api.registerAgent('planner');
  caseId = (await api.openCase()).id;
});

/** Polls until the run has ended; runs started over HTTP finish in the app's background. */
async function finished(runId: string): Promise<AgentRun> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const run = (await api.inject({ method: 'GET', url: `/api/runs/${runId}` }, 'auditor')).json<AgentRun>();
    if (run.status !== 'queued' && run.status !== 'running') return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`run ${runId} did not end`);
}

const assign = (agentId: string, body: Record<string, unknown>, who: 'admin' | 'approver' = 'admin') =>
  api.inject({ method: 'PUT', url: `/api/agents/${agentId}/assignment`, payload: { model: null, pricing: null, ...body } }, who);

test('each role works as its file says until an admin assigns it another runtime and model, which is audited', async () => {
  const before = (await api.inject({ method: 'GET', url: '/api/runner' }, 'auditor')).json<RunnerView>();
  assert.deepEqual(
    before.runtimes.map((runtime) => [runtime.id, runtime.available]),
    [
      ['claude-code', true],
      ['codex', true],
      ['gemini', false],
    ],
  );
  assert.deepEqual(before.roles.find((role) => role.id === 'planner')?.assignment, { runtime: 'claude-code', model: 'opus', pricing: null, assigned: null });

  assert.equal((await assign('planner', { runtime: 'codex' }, 'approver')).statusCode, 403, 'only admins');
  const refused = await assign('planner', { runtime: 'gemini', model: 'gemini-2.5-pro' });
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json<{ error: string }>().error, /Gemini CLI \(Google\) is not set up on this server\. Available: Claude Code \(Anthropic\), Codex CLI \(OpenAI\)/);
  assert.equal((await assign('planner', { runtime: 'codex', model: 'gpt 5; rm -rf' })).statusCode, 400, 'not a model name');

  const saved = await assign('planner', { runtime: 'codex', model: 'gpt-5-codex', pricing: { inputUsdPerMTok: 1.25, outputUsdPerMTok: 10 } });
  assert.equal(saved.statusCode, 200, saved.body);
  const entry = (await api.auditEntries()).filter((e: AuditEntry) => e.eventType === 'agent.assigned').at(-1);
  assert.deepEqual(entry?.actor, { type: 'human', id: 'admin' });
  assert.deepEqual(entry?.payload, {
    runtime: 'codex',
    model: 'gpt-5-codex',
    pricing: { inputUsdPerMTok: 1.25, outputUsdPerMTok: 10 },
    before: null,
  });

  const started = await api.inject({ method: 'POST', url: `/api/cases/${caseId}/runs`, payload: { agentId: 'planner', task: 'Plan the export.' } }, 'approver');
  assert.equal(started.statusCode, 201, started.body);
  const run = await finished(started.json<AgentRun>().id);
  assert.equal(claude.launches.length, 0);
  assert.deepEqual(
    codex.launches.map((spec) => [spec.role.id, spec.model]),
    [['planner', 'gpt-5-codex']],
  );
  assert.deepEqual([run.runtime, run.model], ['codex', 'gpt-5-codex'], 'the run records what it ran on');
  const requested = (await api.auditEntries()).find((e: AuditEntry) => e.eventType === 'agent.run_requested' && e.subject.id === run.id);
  assert.deepEqual([requested?.payload.runtime, requested?.payload.model], ['codex', 'gpt-5-codex']);

  // Other roles keep theirs.
  const other = await api.inject({ method: 'POST', url: `/api/cases/${caseId}/runs`, payload: { agentId: 'clarifier', task: 'Ask.' } }, 'approver');
  await finished(other.json<AgentRun>().id);
  assert.deepEqual(
    claude.launches.map((spec) => [spec.role.id, spec.model]),
    [['clarifier', null]],
  );
});

test('a bulk Codex assignment uses published prices without saving overrides and counts cached input once', async () => {
  const policy: Policy = { ...context.policy, costBudgets: [{ usd: 0.8, per: 'day', reason: 'Daily cap.' }] };
  const services = createServices(context.pool, fixedPolicy(policy), { runner: RUNNER });
  codex.script = async () => ({ result: 'Done.', inputTokens: 200_000, cachedInputTokens: 150_000, outputTokens: 10_000 });
  await services.runs.assignAll({ scope: 'all', runtime: 'codex', model: 'gpt-6.3-astra', pricing: null, by: TEST_SETUP });
  const start = () => services.runs.start({ caseId, agentId: 'clarifier', task: 'Ask.', by: TEST_SETUP });
  const run = await start();
  await services.runs.settled();
  const ended = await services.runs.get(run.id);
  // 50k fresh input + 150k cached input + 10k output.
  assert.deepEqual([ended.status, ended.costUsd], ['succeeded', 0.86]);
  const audit = (await api.auditEntries()).find((e) => e.eventType === 'agent.run_finished' && e.subject.id === run.id);
  assert.deepEqual(audit?.payload.costEstimate, {
    pricing: { inputUsdPerMTok: 8, cachedInputUsdPerMTok: 0.4, outputUsdPerMTok: 40 },
    cachedInputTokens: 150_000,
  });
  await assert.rejects(start(), /Budget exhausted/);
  const roles = await services.runs.assignments();
  for (const { assignment } of roles) {
    assert.equal(assignment.assigned?.pricing, null);
    assert.deepEqual(assignment.pricing, { inputUsdPerMTok: 8, cachedInputUsdPerMTok: 0.4, outputUsdPerMTok: 40 });
  }
});

test('published pricing works for role defaults and gives way to explicit prices and reported costs', async () => {
  const policy: Policy = { ...context.policy, costBudgets: [{ usd: 5, per: 'day', reason: 'Daily cap.' }] };
  const role = testRole('planner', { runtime: 'codex', model: 'gpt-6.3-astra' });
  const runner = { ...RUNNER, roles: new Map([[role.id, role]]) };
  const services = createServices(context.pool, fixedPolicy(policy), { runner });
  const runCost = async (costUsd: number | null) => {
    codex.script = async () => ({ result: 'Done.', inputTokens: 100_000, cachedInputTokens: 50_000, outputTokens: 10_000, costUsd });
    const run = await services.runs.start({ caseId, agentId: role.id, task: 'Plan.', by: TEST_SETUP });
    await services.runs.settled();
    return (await services.runs.get(run.id)).costUsd;
  };
  assert.equal(await runCost(null), 0.82);
  const pricing = { inputUsdPerMTok: 2, outputUsdPerMTok: 5 };
  await services.runs.assign({ agentId: role.id, runtime: role.runtime, model: role.model, pricing, by: TEST_SETUP });
  assert.equal(await runCost(null), 0.25);
  assert.equal(await runCost(0.13), 0.13);
});

test('an unknown model still needs manual prices under cost budgets', async () => {
  const policy: Policy = { ...context.policy, costBudgets: [{ usd: 5, per: 'day', reason: 'Five dollars a day.' }] };
  const services = createServices(context.pool, fixedPolicy(policy), { runner: RUNNER });
  codex.script = async () => ({ result: 'Planned.', inputTokens: 200_000, outputTokens: 10_000 });

  await services.runs.assign({ agentId: 'planner', runtime: 'codex', model: 'custom-model', pricing: null, by: TEST_SETUP });
  await assert.rejects(services.runs.start({ caseId, agentId: 'planner', task: 'Plan.', by: TEST_SETUP }), {
    name: 'ValidationError',
    message: /planner works with Codex CLI \(OpenAI\), which reports tokens but no cost\. The policy has cost budgets/,
  });

  await services.runs.assign({
    agentId: 'planner',
    runtime: 'codex',
    model: 'custom-model',
    pricing: { inputUsdPerMTok: 1.25, outputUsdPerMTok: 10 },
    by: TEST_SETUP,
  });
  const run = await services.runs.start({ caseId, agentId: 'planner', task: 'Plan.', by: TEST_SETUP });
  await services.runs.settled();
  const ended = await services.runs.get(run.id);
  // 200,000 × 1.25 + 10,000 × 10, per million tokens.
  assert.deepEqual([ended.status, ended.inputTokens, ended.outputTokens, ended.costUsd], ['succeeded', 200_000, 10_000, 0.35]);
});

test('an agent registered with a runtime and model records it as its assignment in the same step, audited', async () => {
  const registered = await api.inject(
    { method: 'POST', url: '/api/agents', payload: { id: 'triage', description: 'Sorts tickets', worksWith: { runtime: 'gemini', model: 'flash' } } },
    'admin',
  );
  assert.equal(registered.statusCode, 201, registered.body);
  const entries = (await api.auditEntries()).filter((e: AuditEntry) => e.subject.id === 'triage');
  assert.deepEqual(
    entries.map((e: AuditEntry) => [e.eventType, e.payload.runtime ?? null, e.payload.model ?? null]),
    [
      ['agent.registered', null, null],
      ['agent.assigned', 'gemini', 'flash'],
    ],
  );
  // It runs outside Trimtab, so a runtime this server lacks is fine; it is listed with the roles.
  const runner = (await api.inject({ method: 'GET', url: '/api/runner' }, 'auditor')).json<RunnerView & { worksWith: { agentId: string; role: boolean; runtime: string; model: string | null }[] }>();
  assert.deepEqual(
    runner.worksWith.map((entry) => [entry.agentId, entry.role, entry.runtime, entry.model]),
    [
      ['clarifier', true, 'claude-code', null],
      ['planner', true, 'claude-code', 'opus'],
      ['triage', false, 'gemini', 'flash'],
    ],
  );
  assert.equal((await assign('triage', { runtime: 'gemini', model: 'pro' })).statusCode, 200, 'admins change it later');
});

test('an agent registered with a malformed model name is not registered at all', async () => {
  const refused = await api.inject(
    { method: 'POST', url: '/api/agents', payload: { id: 'triage', worksWith: { runtime: 'codex', model: 'gpt 6; rm -rf' } } },
    'admin',
  );
  assert.equal(refused.statusCode, 400);
  assert.equal((await api.inject({ method: 'GET', url: '/api/agents/triage' }, 'auditor')).statusCode, 404);
});

test('on a fresh installation, the roles are registered as agents by Trimtab, so they can be assigned and run', async () => {
  const runner: RunnerOptions = { ...RUNNER, roles: new Map([...RUNNER.roles, ['reviewer', testRole('reviewer')]]) };
  const services = createServices(context.pool, fixedPolicy(context.policy), { runner });
  await services.runs.assign({ agentId: 'reviewer', runtime: 'codex', model: 'gpt-6.2-sol', pricing: null, by: TEST_SETUP });
  const reviewer = await services.agents.get('reviewer');
  assert.equal(reviewer.hasToken, false, 'its runs authenticate with run tokens');
  const registered = (await api.auditEntries()).filter((e: AuditEntry) => e.eventType === 'agent.registered' && e.subject.id === 'reviewer');
  assert.deepEqual(
    registered.map((e: AuditEntry) => e.actor),
    [{ type: 'system', id: 'runner' }],
    'once, by the runner',
  );
  await services.runs.assignments();
  assert.equal((await api.auditEntries()).filter((e: AuditEntry) => e.eventType === 'agent.registered' && e.subject.id === 'reviewer').length, 1);
});

test('admins can assign one runtime and model to all managed roles at once, auditing each agent', async () => {
  await api.registerAgent('external-bot');
  const forbidden = await api.inject(
    { method: 'PUT', url: '/api/agents/assignment', payload: { runtime: 'codex', model: 'gpt-6.2-sol', pricing: null } },
    'approver',
  );
  assert.equal(forbidden.statusCode, 403);

  const managedRes = await api.inject(
    { method: 'PUT', url: '/api/agents/assignment', payload: { runtime: 'codex', model: 'gpt-6.2-sol', pricing: null, scope: 'managed' } },
    'admin',
  );
  assert.equal(managedRes.statusCode, 200, managedRes.body);
  const managed = managedRes.json<{ updated: string[]; runtime: string; model: string | null }>();
  assert.deepEqual(managed.updated.sort(), ['clarifier', 'planner']);
  assert.equal(managed.runtime, 'codex');
  assert.equal(managed.model, 'gpt-6.2-sol');

  const assignedAudits = (await api.auditEntries()).filter((e: AuditEntry) => e.eventType === 'agent.assigned');
  assert.equal(assignedAudits.length, 2);

  // Scope 'all' also covers external agents, while never touching internal 'trimtab'.
  await api.registerAgent('trimtab');
  const allRes = await api.inject(
    { method: 'PUT', url: '/api/agents/assignment', payload: { runtime: 'codex', model: 'gpt-6.2-astra', pricing: null, scope: 'all' } },
    'admin',
  );
  assert.equal(allRes.statusCode, 200, allRes.body);
  const all = allRes.json<{ updated: string[] }>();
  assert.ok(all.updated.includes('external-bot'));
  assert.ok(!all.updated.includes('trimtab'));
});

test('an external worker can request its own assignment when opening or reusing a case', async () => {
  const token = await api.registerAgent('external');
  const open = (query = '') => api.inject({
    method: 'POST', url: '/api/cases' + query, headers: { authorization: 'Bearer ' + token },
    payload: { title: 'Build failed', externalRef: 'build:123' },
  }, 'anonymous');
  const first = await open('?includeAssignment=true');
  assert.equal(first.statusCode, 201, first.body);
  assert.equal(first.json().assignment, null);
  assert.equal((await assign('external', { runtime: 'codex', model: 'gpt-6.3-astra' })).statusCode, 200);
  assert.equal((await open()).json().assignment, undefined);
  const retry = await open('?includeAssignment=true');
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.json().id, first.json().id);
  assert.deepEqual(retry.json().assignment, { runtime: 'codex', model: 'gpt-6.3-astra' });
});
