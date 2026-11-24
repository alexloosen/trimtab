import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GitWorkspace } from '@trimtab/connectors';
import type { AgentRun } from '@trimtab/core';
import { claimNextQueuedRun, createRun } from '@trimtab/db';
import type { AgentLauncher, LaunchResult, LaunchSpec } from '../src/runner/agent-launcher.ts';
import { agentEnvironment, ClaudeCodeLauncher, claudeArguments } from '../src/runner/claude-code-launcher.ts';
import { loadRoles, parseRole, type RoleDefinition } from '../src/runner/roles.ts';
import { createServices, DEFAULT_RUNNER_OPTIONS, type RunnerOptions } from '../src/services/index.ts';
import { apiClient, TEST_SETUP, useTestApp } from './helpers.ts';

/** A launcher whose agent is a function: it gets the spec, acts with the token, and returns the outcome. */
class ScriptedLauncher implements AgentLauncher {
  readonly launches: LaunchSpec[] = [];
  script: (spec: LaunchSpec) => Promise<Partial<LaunchResult>> = async () => ({ result: 'Done.' });

  async launch(spec: LaunchSpec): Promise<LaunchResult> {
    this.launches.push(spec);
    const outcome = await this.script(spec);
    return { ok: true, result: null, error: null, sessionId: null, costUsd: null, turns: null, ...outcome };
  }
}

const role = (id: string, extra: Partial<RoleDefinition> = {}): RoleDefinition => ({
  id,
  description: `Test role ${id}`,
  instructions: `You are ${id}.`,
  tools: [],
  allow: [],
  workspace: false,
  model: null,
  ...extra,
});

const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-runs-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));
const launcher = new ScriptedLauncher();
const RUNNER: RunnerOptions = {
  ...DEFAULT_RUNNER_OPTIONS,
  launcher,
  roles: new Map([['clarifier', role('clarifier')]]),
  runsDir,
  concurrency: 1,
  onError: (error) => assert.fail(String(error)),
};
const context = useTestApp({ runner: RUNNER });
const api = apiClient(context);

let caseId: string;

beforeEach(async () => {
  launcher.launches.length = 0;
  launcher.script = async () => ({ result: 'Done.' });
  await api.registerAgent('clarifier');
  caseId = (await api.openCase()).id;
});

async function startRun(onCase = caseId, body: Record<string, unknown> = {}) {
  return api.inject(
    { method: 'POST', url: `/api/cases/${onCase}/runs`, payload: { agentId: 'clarifier', task: 'Ask which period to export.', ...body } },
    'approver',
  );
}

/** Polls until the run has ended; runs started over HTTP finish in the app's background. */
async function finished(runId: string): Promise<AgentRun> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const run = (await api.inject({ method: 'GET', url: `/api/runs/${runId}` }, 'auditor')).json<AgentRun>();
    if (run.status !== 'queued' && run.status !== 'running') return run;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`run ${runId} did not end`);
}

/** Lets a test hold a scripted agent in the middle of its run. */
function gate() {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

const asAgent = (token: string, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) =>
  context.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload } : {}) });

test('an approver starts a run; the agent proposes with its run token, and the run records its outcome', async () => {
  let token = '';
  let actionId = '';
  launcher.script = async (spec) => {
    token = spec.token;
    assert.ok(existsSync(spec.workDir), 'the run has a working directory');
    const proposed = await asAgent(spec.token, 'POST', '/api/actions', api.actionBody(caseId));
    assert.equal(proposed.statusCode, 201, proposed.body);
    actionId = proposed.json().id;
    return { result: 'Asked the customer.', sessionId: 'session-1', costUsd: 0.12, turns: 3 };
  };

  const started = await startRun();
  assert.equal(started.statusCode, 201, started.body);
  const run = await finished(started.json<AgentRun>().id);
  assert.deepEqual(
    [run.status, run.agentId, run.result, run.sessionId, run.costUsd, run.turns, run.startedBy],
    ['succeeded', 'clarifier', 'Asked the customer.', 'session-1', 0.12, 3, { type: 'human', id: 'approver' }],
  );

  const [spec] = launcher.launches;
  assert.match(spec!.token, /^ttr_/);
  assert.match(
    spec!.prompt,
    new RegExp(`^Trimtab case TT-\\d+ \\(case id ${caseId}\\): "Customer wants a CSV export"\\n\\nAsk which period to export\\.`),
  );
  assert.equal(spec!.role.id, 'clarifier');
  assert.equal(existsSync(spec!.workDir), false, 'the working directory is removed afterwards');

  const action = (await api.inject({ method: 'GET', url: `/api/actions/${actionId}` })).json();
  assert.equal(action.runId, run.id, 'the action remembers the run that proposed it');
  assert.equal((await asAgent(token, 'POST', '/api/actions', api.actionBody(caseId))).statusCode, 401, 'the token ends with the run');

  const audit = (await api.auditEntries()).filter((e) => e.subject.type === 'agent_run');
  assert.deepEqual(
    audit.map((e) => [e.eventType, `${e.actor.type}:${e.actor.id}`]),
    [
      ['agent.run_requested', 'human:approver'],
      ['agent.run_started', 'system:runner'],
      ['agent.run_finished', 'system:runner'],
    ],
  );
  assert.match(String(audit[0]?.payload.taskSha256), /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(audit), /Ask which period/, 'the task stays out of the audit log');
});

test('a run token works on its own case only: no other cases, no new cases', async () => {
  const other = (await api.openCase('Another customer')).id;
  launcher.script = async (spec) => {
    const elsewhere = await asAgent(spec.token, 'POST', '/api/actions', api.actionBody(other));
    assert.equal(elsewhere.statusCode, 403);
    assert.match(elsewhere.json().error, /^This run works on case TT-\d+ only$/);
    assert.equal((await asAgent(spec.token, 'POST', '/api/cases', { title: 'New' })).statusCode, 403);

    const mcp = async (name: string, args: Record<string, unknown>) =>
      (
        await context.app.inject({
          method: 'POST',
          url: '/mcp',
          headers: { authorization: `Bearer ${spec.token}`, accept: 'application/json, text/event-stream' },
          payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
        })
      ).json().result;
    assert.equal((await mcp('case_messages', { caseId })).isError, undefined);
    const foreign = await mcp('case_messages', { caseId: other });
    assert.deepEqual([foreign.isError, foreign.content[0].text], [true, 'This run works on its own case only']);
    assert.equal((await mcp('open_case', { title: 'New' })).isError, true);
    return { result: 'Stayed on my case.' };
  };
  assert.equal((await finished((await startRun()).json().id)).status, 'succeeded');
});

test('one run per case at a time; beyond the concurrency limit, runs wait in the queue', async () => {
  const hold = gate();
  launcher.script = async (spec) => {
    if (launcher.launches.length === 1) await hold.opened;
    return { result: `Done with ${spec.runId}.` };
  };
  const first = (await startRun()).json<AgentRun>();
  assert.equal(first.status, 'running');
  const again = await startRun();
  assert.equal(again.statusCode, 409);
  assert.match(again.json().error, /^TT-\d+ already has an agent run in progress$/);

  const second = (await startRun((await api.openCase('Second')).id)).json<AgentRun>();
  assert.equal(second.status, 'queued', 'the only slot is taken');
  hold.open();
  assert.equal((await finished(first.id)).status, 'succeeded');
  assert.equal((await finished(second.id)).status, 'succeeded');
});

test('cancelling stops the agent, records who did it, and ends the token', async () => {
  let token = '';
  const started = gate();
  launcher.script = async (spec) => {
    token = spec.token;
    started.open();
    await new Promise((resolve) => spec.signal.addEventListener('abort', resolve));
    return { ok: false, error: 'killed' };
  };
  const run = (await startRun()).json<AgentRun>();
  await started.opened;
  const cancelled = await api.inject({ method: 'POST', url: `/api/runs/${run.id}/cancel` }, 'approver');
  assert.equal(cancelled.statusCode, 200, cancelled.body);
  const ended = await finished(run.id);
  assert.deepEqual([ended.status, ended.error], ['cancelled', 'Cancelled by approver']);
  assert.equal((await asAgent(token, 'POST', '/api/actions', api.actionBody(caseId))).statusCode, 401);
  assert.equal((await api.inject({ method: 'POST', url: `/api/runs/${run.id}/cancel` }, 'approver')).statusCode, 409);
  assert.equal((await api.inject({ method: 'POST', url: `/api/runs/${run.id}/cancel` }, 'auditor')).statusCode, 403);
});

test('a run past its time limit is stopped and recorded as timed out', async () => {
  const slow = new ScriptedLauncher();
  slow.script = async (spec) => {
    await new Promise((resolve) => spec.signal.addEventListener('abort', resolve));
    return { ok: false };
  };
  const services = createServices(context.pool, context.policy, { runner: { ...RUNNER, launcher: slow, timeoutMinutes: 0.002 } });
  const run = await services.runs.start({ caseId, agentId: 'clarifier', task: 'Wait.', by: TEST_SETUP });
  await services.runs.settled();
  const ended = await services.runs.get(run.id);
  assert.deepEqual([ended.status, ended.error], ['timed_out', 'No result after 0.002 minutes']);
});

test('runs left running by a stopped server are interrupted when it starts again', async () => {
  const run = await createRun(context.pool, { caseId, agentId: 'clarifier', task: 'Orphan.', workspace: null, startedBy: TEST_SETUP });
  await claimNextQueuedRun(context.pool, { hash: 'x'.repeat(64), expiresAt: new Date(Date.now() + 60_000) });
  const services = createServices(context.pool, context.policy, { runner: RUNNER });
  await services.runs.resume();
  assert.equal((await services.runs.get(run.id)).status, 'interrupted');
});

test('runs need a known role, an active agent and a runner', async () => {
  const unknown = await startRun(caseId, { agentId: 'poet' });
  assert.deepEqual([unknown.statusCode, unknown.json().error], [400, 'There is no role poet; roles: clarifier']);
  await context.services.agents.pause('clarifier', TEST_SETUP);
  assert.equal((await startRun()).statusCode, 403);
  const off = createServices(context.pool, context.policy);
  await assert.rejects(off.runs.start({ caseId, agentId: 'clarifier', task: 'x', by: TEST_SETUP }), /Agent runs are off/);
  assert.equal((await api.inject({ method: 'GET', url: '/api/runner' }, 'auditor')).json().enabled, true);
});

test("roles that write code work in a worktree on the case's branch, and their commits stay on it", async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-worktree-'));
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const remote = join(dir, 'remote', 'acme', 'app.git');
    const workingCopy = join(dir, 'workspaces', 'acme', 'app');
    mkdirSync(remote, { recursive: true });
    mkdirSync(workingCopy, { recursive: true });
    git(remote, 'init', '-q', '--bare', '-b', 'main');
    git(workingCopy, 'init', '-q', '-b', 'main');
    git(workingCopy, 'config', 'core.autocrlf', 'false');
    writeFileSync(join(workingCopy, 'README.md'), '# App\n');
    git(workingCopy, 'add', '.');
    git(workingCopy, '-c', 'user.name=Setup', '-c', 'user.email=setup@test', 'commit', '-q', '-m', 'Initial');
    git(workingCopy, 'push', '-q', remote, 'main');

    const coder = new ScriptedLauncher();
    coder.script = async (spec) => {
      writeFileSync(join(spec.workDir, 'export.ts'), `export const run = ${coder.launches.length};\n`);
      const env = {
        ...process.env,
        GIT_AUTHOR_NAME: spec.author.name,
        GIT_AUTHOR_EMAIL: spec.author.email,
        GIT_COMMITTER_NAME: spec.author.name,
        GIT_COMMITTER_EMAIL: spec.author.email,
      };
      execFileSync('git', ['add', '.'], { cwd: spec.workDir });
      execFileSync('git', ['commit', '-q', '-m', 'Add export'], { cwd: spec.workDir, env });
      return { result: execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: spec.workDir, encoding: 'utf8' }).trim() };
    };
    await api.registerAgent('implementer');
    const services = createServices(context.pool, context.policy, {
      runner: {
        ...RUNNER,
        launcher: coder,
        roles: new Map([['implementer', role('implementer', { workspace: true })]]),
        workspace: new GitWorkspace({ token: 'unused', workspaceDir: join(dir, 'workspaces'), gitUrl: join(dir, 'remote').replaceAll('\\', '/') }),
        repos: ['acme/app'],
        runsDir: join(dir, 'runs'),
      },
    });

    const first = await services.runs.start({ caseId, agentId: 'implementer', task: 'Implement it.', by: TEST_SETUP });
    await services.runs.settled();
    const done = await services.runs.get(first.id);
    const branch = done.workspace?.branch ?? '';
    assert.match(branch, /^agent\/tt-\d+$/);
    assert.deepEqual([done.status, done.result], ['succeeded', branch]);
    assert.match(coder.launches[0]?.prompt ?? '', /git rev-parse HEAD/);

    const second = await services.runs.start({ caseId, agentId: 'implementer', task: 'Address the review.', by: TEST_SETUP });
    await services.runs.settled();
    assert.equal((await services.runs.get(second.id)).status, 'succeeded', (await services.runs.get(second.id)).error ?? '');
    assert.equal(
      git(workingCopy, 'log', '--format=%an', branch),
      'implementer (Trimtab agent)\nimplementer (Trimtab agent)\nSetup',
      'the second run continued the branch',
    );
    assert.equal(git(workingCopy, 'worktree', 'list').split('\n').length, 1, 'worktrees are removed after each run');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the roles in the repository load, and each is an agent of the default policy', async () => {
  const roles = await loadRoles(fileURLToPath(new URL('../../../agents/roles', import.meta.url)));
  assert.deepEqual([...roles.keys()], ['clarifier', 'implementer', 'intake', 'planner', 'release', 'reviewer']);
  for (const id of roles.keys()) assert.ok(context.defaultPolicy.agents?.[id], `${id} is in the policy`);
  assert.equal(roles.get('implementer')?.workspace, true);
  assert.throws(() => parseRole('x', 'no front matter'), /must start with front matter/);
  assert.throws(() => parseRole('x', '---\ndescription: X\nsudo: true\n---\nGo.'), /unknown field sudo/);
});

test('Claude Code gets a restricted command line, the token only in its environment, and the prompt on stdin', async () => {
  const work = mkdtempSync(join(tmpdir(), 'trimtab-claude-'));
  const record = join(work, 'record.json');
  const script = fileURLToPath(new URL('./fixtures/fake-claude.ts', import.meta.url));
  const spec = (signal = new AbortController().signal): LaunchSpec => ({
    runId: 'r1',
    role: role('clarifier'),
    prompt: 'Trimtab case TT-1: "Quotes" and newlines\nsurvive.',
    mcpUrl: 'http://127.0.0.1:4100/mcp',
    token: 'ttr_secret-run-token',
    workDir: work,
    author: { name: 'clarifier (Trimtab agent)', email: 'clarifier@agents.trimtab.invalid' },
    signal,
  });
  const fake = (mode: string) => new ClaudeCodeLauncher({ command: process.execPath, commandArgs: [script, record, mode], maxBudgetUsd: 2 });
  const previous = process.env.TRIMTAB_GITHUB_TOKEN;
  process.env.TRIMTAB_GITHUB_TOKEN = 'ghp_server-secret';
  try {
    const result = await fake('ok').launch(spec());
    assert.deepEqual(result, { ok: true, result: 'Asked the customer.', error: null, sessionId: 's-1', costUsd: 0.42, turns: 4 });
    const seen = JSON.parse(readFileSync(record, 'utf8')) as { args: string[]; env: Record<string, string>; prompt: string };
    assert.equal(seen.prompt, spec().prompt);
    assert.deepEqual(seen.args, claudeArguments(spec(), { maxBudgetUsd: 2 }));
    for (const flag of ['--print', '--restricted', '--strict-mcp-config']) assert.ok(seen.args.includes(flag), flag);
    assert.equal(seen.args[seen.args.indexOf('--tools') + 1], '', 'no built-in tools for this role');
    assert.deepEqual(seen.args.slice(seen.args.indexOf('--allowedTools') + 1), ['mcp__trimtab__*']);
    assert.doesNotMatch(seen.args.join(' '), /ttr_secret/, 'the token is not on the command line');
    assert.equal(seen.env.TRIMTAB_RUN_TOKEN, 'ttr_secret-run-token');
    assert.equal(seen.env.TRIMTAB_GITHUB_TOKEN, undefined, "the server's secrets stay with the server");
    assert.equal(seen.env.DATABASE_URL, undefined);
    assert.equal(seen.env.GIT_AUTHOR_NAME, 'clarifier (Trimtab agent)');

    const failed = await fake('fail').launch(spec());
    assert.deepEqual([failed.ok, failed.error, failed.turns], [false, 'error_max_budget_usd', 9]);

    rmSync(record);
    const controller = new AbortController();
    const sleeping = fake('sleep').launch(spec(controller.signal));
    // Abort once the agent is up and has read its prompt.
    while (!existsSync(record)) await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort('cancelled');
    assert.equal((await sleeping).ok, false, 'an aborted run returns once its process is gone');
  } finally {
    if (previous === undefined) delete process.env.TRIMTAB_GITHUB_TOKEN;
    else process.env.TRIMTAB_GITHUB_TOKEN = previous;
    rmSync(work, { recursive: true, force: true });
  }
  assert.deepEqual(Object.keys(agentEnvironment(spec(), { DATABASE_URL: 'x', Path: 'C:\\bin' })).sort(), [
    'GIT_AUTHOR_EMAIL',
    'GIT_AUTHOR_NAME',
    'GIT_COMMITTER_EMAIL',
    'GIT_COMMITTER_NAME',
    'Path',
    'TRIMTAB_RUN_TOKEN',
  ]);
});
