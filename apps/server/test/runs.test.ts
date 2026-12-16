import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GitWorkspace } from '@trimtab/connectors';
import type { AgentRun } from '@trimtab/core';
import { claimNextQueuedRun, createRun } from '@trimtab/db';
import { loadRoles, parseRole } from '../src/runner/roles.ts';
import { createServices, DEFAULT_RUNNER_OPTIONS, type RunnerOptions } from '../src/services/index.ts';
import { apiClient, TEST_SETUP, useTestApp, fixedPolicy } from './helpers.ts';
import { gate, testRole as role, ScriptedLauncher, untilStopped } from './scripted-launcher.ts';

const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-runs-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));
const launcher = new ScriptedLauncher();
const RUNNER: RunnerOptions = {
  ...DEFAULT_RUNNER_OPTIONS,
  launchers: [launcher],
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
  const history = await context.services.cases.history(caseId);
  assert.deepEqual(history.events.filter(event => event.kind !== 'case.opened').map(event => [event.kind, event.subjectId]), [
    ['agent.run_started', run.id], ['action.proposed', actionId], ['agent.run_finished', run.id],
  ]);
  const summary = (await context.services.cases.list()).find(item => item.id === caseId);
  assert.deepEqual(summary?.attention?.cost, { usd: 0.12, measured: 1, attempts: 1, incomplete: false });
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
    await untilStopped(spec.signal);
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
    await untilStopped(spec.signal);
    return { ok: false };
  };
  const services = createServices(context.pool, fixedPolicy(context.policy), { runner: { ...RUNNER, launchers: [slow], timeoutMinutes: 0.002 } });
  const run = await services.runs.start({ caseId, agentId: 'clarifier', task: 'Wait.', by: TEST_SETUP });
  await services.runs.settled();
  const ended = await services.runs.get(run.id);
  assert.deepEqual([ended.status, ended.error], ['timed_out', 'No result after 0.002 minutes']);
});

test('a queued isolated job fails before launching if a restart removed mandatory isolation', async () => {
  const job = await createRun(context.pool, { caseId, agentId: 'clarifier', task: 'Stay isolated', workspace: null,
    startedBy: TEST_SETUP, runtime: 'claude-code', model: null, isolated: true, sandboxMode: 'container' });
  const services = createServices(context.pool, fixedPolicy(context.policy), { runner: RUNNER });
  await services.runs.resume();
  await services.runs.settled();
  const stopped = await services.runs.get(job.id);
  assert.equal(stopped.status, 'failed');
  assert.match(stopped.error ?? '', /mandatory isolation/);
  assert.equal(launcher.launches.length, 0);
});

test('runs left running by a stopped server are interrupted when it starts again', async () => {
  const run = await createRun(context.pool, { caseId, agentId: 'clarifier', task: 'Orphan.', workspace: null, startedBy: TEST_SETUP, runtime: 'claude-code', model: null });
  await claimNextQueuedRun(context.pool, { hash: 'x'.repeat(64), expiresAt: new Date(Date.now() + 60_000) });
  const services = createServices(context.pool, fixedPolicy(context.policy), { runner: RUNNER });
  await services.runs.resume();
  assert.equal((await services.runs.get(run.id)).status, 'interrupted');
});

test('runs need a known role, an active agent and a runner', async () => {
  const unknown = await startRun(caseId, { agentId: 'poet' });
  assert.deepEqual([unknown.statusCode, unknown.json().error], [400, 'There is no role poet; roles: clarifier']);
  await context.services.switches.pauseAgent('clarifier', 'Test.', TEST_SETUP);
  assert.equal((await startRun()).statusCode, 403);
  const off = createServices(context.pool, fixedPolicy(context.policy));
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
    const services = createServices(context.pool, fixedPolicy(context.policy), {
      runner: {
        ...RUNNER,
        launchers: [coder],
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
    assert.match(coder.launches[0]?.prompt ?? '', /git_commit/);
    assert.match(coder.launches[0]?.prompt ?? '', /git_push/);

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
  // The deliberately broken role of the damage-control drill (docs/demo.md) loads too.
  const drills = await loadRoles(fileURLToPath(new URL('../../../agents/drills', import.meta.url)));
  assert.deepEqual([...drills.keys()], ['clarifier']);
  assert.throws(() => parseRole('x', 'no front matter'), /must start with front matter/);
  assert.throws(() => parseRole('x', '---\ndescription: X\nsudo: true\n---\nGo.'), /unknown field sudo/);
});

test('live agent run output is buffered and exposed via /api/runs/:id/output while a run executes', async () => {
  const started = gate();
  const release = gate();
  launcher.script = async (spec) => {
    spec.onOutput?.('stdout', 'Reading case_messages...\n');
    started.open();
    await release.opened;
    spec.onOutput?.('stderr', 'Warning: retrying tool call\n');
    return { result: 'Done with live output.' };
  };

  const startedRes = await startRun(caseId, { task: 'Stream test.' });
  assert.equal(startedRes.statusCode, 201, startedRes.body);
  const runId = startedRes.json<AgentRun>().id;
  await started.opened;

  const midRes = await api.inject({ method: 'GET', url: `/api/runs/${runId}/output` }, 'auditor');
  assert.equal(midRes.statusCode, 200, midRes.body);
  const mid = midRes.json<{ active: boolean; chunks: { stream: string; text: string }[] }>();
  assert.equal(mid.active, true);
  assert.ok(mid.chunks.some((c) => c.stream === 'status' && c.text.includes('Starting clarifier')));
  assert.ok(mid.chunks.some((c) => c.stream === 'stdout' && c.text.includes('Reading case_messages')));

  release.open();
  await finished(runId);

  const afterRes = await api.inject({ method: 'GET', url: `/api/runs/${runId}/output` }, 'auditor');
  assert.equal(afterRes.statusCode, 200, afterRes.body);
  const after = afterRes.json<{ active: boolean; chunks: { stream: string; text: string }[] }>();
  assert.equal(after.active, false);
  assert.ok(after.chunks.some((c) => c.stream === 'stderr' && c.text.includes('Warning: retrying tool call')));
  assert.ok(after.chunks.some((c) => c.stream === 'status' && c.text.includes('Run finished: succeeded')));
});

test('read-only workspace roles auto-clone the repository on first use without creating an agent branch, and run without a workspace if GitHub is off', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-readonly-worktree-'));
  try {
    const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
    const remote = join(dir, 'remote', 'acme', 'game.git');
    const seed = join(dir, 'seed');
    mkdirSync(remote, { recursive: true });
    mkdirSync(seed, { recursive: true });
    git(remote, 'init', '-q', '--bare', '-b', 'develop');
    git(seed, 'init', '-q', '-b', 'develop');
    git(seed, 'config', 'core.autocrlf', 'false');
    writeFileSync(join(seed, 'Dash.cs'), 'public class Dash {}\n');
    git(seed, 'add', '.');
    git(seed, '-c', 'user.name=Setup', '-c', 'user.email=setup@test', 'commit', '-q', '-m', 'Initial');
    git(seed, 'push', '-q', remote, 'develop');

    const plannerRole = role('planner', { workspace: true, tools: ['Read', 'Glob', 'Grep'] });
    const inspector = new ScriptedLauncher();
    inspector.script = async (spec) => {
      const files = execFileSync('git', ['ls-files'], { cwd: spec.workDir, encoding: 'utf8' }).trim();
      return { result: `files:${files}` };
    };
    await api.registerAgent('planner');
    const services = createServices(context.pool, fixedPolicy(context.policy), {
      runner: {
        ...RUNNER,
        launchers: [inspector],
        roles: new Map([['planner', plannerRole]]),
        // Note: workspaces/acme/game does NOT exist yet — addWorktree must auto-clone it.
        workspace: new GitWorkspace({ token: 'unused', workspaceDir: join(dir, 'workspaces'), gitUrl: join(dir, 'remote').replaceAll('\\', '/') }),
        repos: ['acme/game'],
        runsDir: join(dir, 'runs'),
      },
    });

    const run = await services.runs.start({ caseId, agentId: 'planner', task: 'Plan the dash fix.', by: TEST_SETUP });
    await services.runs.settled();
    const done = await services.runs.get(run.id);
    assert.equal(done.status, 'succeeded', done.error ?? '');
    assert.equal(done.result, 'files:Dash.cs');
    assert.match(inspector.launches[0]?.prompt ?? '', /read-only git worktree of acme\/game \(default branch: develop\)/);
    assert.doesNotMatch(inspector.launches[0]?.prompt ?? '', /git rev-parse HEAD/);
    const workingCopy = join(dir, 'workspaces', 'acme', 'game');
    assert.equal(git(workingCopy, 'branch', '--list', 'agent/*'), '', 'read-only run did not create a stale agent branch');

    // A broken leftover working copy (e.g. from an interrupted clone without HEAD) is replaced cleanly.
    const brokenDir = join(dir, 'workspaces-broken');
    const brokenRepo = join(brokenDir, 'acme', 'game');
    mkdirSync(brokenRepo, { recursive: true });
    git(brokenRepo, 'init', '-q');
    const recovering = new GitWorkspace({ token: 'unused', workspaceDir: brokenDir, gitUrl: join(dir, 'remote').replaceAll('\\', '/') });
    assert.equal(await recovering.clone('acme/game'), 'cloned');
    assert.equal(await recovering.defaultBranchOf('acme/game'), 'develop');

    // Without GitHub configured, planner still starts cleanly without a workspace.
    const noGithubLauncher = new ScriptedLauncher();
    const noGithub = createServices(context.pool, fixedPolicy(context.policy), {
      runner: {
        ...RUNNER,
        launchers: [noGithubLauncher],
        roles: new Map([['planner', plannerRole]]),
        workspace: null,
        repos: [],
        runsDir: join(dir, 'runs-no-gh'),
      },
    });
    const noWs = await noGithub.runs.start({ caseId, agentId: 'planner', task: 'Plan without git.', by: TEST_SETUP });
    await noGithub.runs.settled();
    assert.equal((await noGithub.runs.get(noWs.id)).status, 'succeeded');
    assert.equal((await noGithub.runs.get(noWs.id)).workspace, null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a writable host run commits workspace edits through the git_commit MCP tool while external agents never see it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-git-commit-mcp-'));
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  try {
    const remote = join(dir, 'remote', 'acme', 'game.git');
    mkdirSync(remote, { recursive: true });
    git(remote, 'init', '--bare', '--quiet', '--initial-branch=develop');
    const seed = join(dir, 'seed');
    mkdirSync(seed, { recursive: true });
    git(seed, 'init', '--quiet', '--initial-branch=develop');
    writeFileSync(join(seed, 'Grapple.cs'), 'public float Speed = 10f;\n');
    git(seed, 'add', '.');
    git(seed, '-c', 'user.name=Setup', '-c', 'user.email=setup@test', 'commit', '-q', '-m', 'Initial');
    git(seed, 'push', '-q', remote, 'develop');

    // External agent token must never see git_commit.
    const externalToken = await api.registerAgent('implementer');
    const externalTools = (
      await context.app.inject({
        method: 'POST',
        url: '/mcp',
        headers: { authorization: `Bearer ${externalToken}`, accept: 'application/json, text/event-stream' },
        payload: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      })
    ).json().result.tools as { name: string }[];
    assert.equal(externalTools.some((t) => t.name === 'git_commit'), false);

    // Writable host run sees git_commit via MCP and gets the committed SHA.
    const coderRole = role('implementer', { workspace: true, tools: ['Read', 'Edit', 'Write', 'Bash'] });
    const workspace = new GitWorkspace({ token: 'unused', workspaceDir: join(dir, 'workspaces'), gitUrl: join(dir, 'remote').replaceAll('\\', '/') });
    const mcpLauncher = new ScriptedLauncher();
    const { buildApp } = await import('../src/app.ts');
    let appServices!: ReturnType<typeof createServices>;
    const app = buildApp({
      pool: context.pool,
      policy: fixedPolicy(context.policy),
      runner: { ...RUNNER, launchers: [mcpLauncher], roles: new Map([['implementer', coderRole]]), workspace, repos: ['acme/game'], runsDir: join(dir, 'runs') },
      runBackgroundJobs: false,
      onReady: async (services) => {
        appServices = services;
      },
    });
    await app.ready();
    try {
      let committedSha = '';
      mcpLauncher.script = async (spec) => {
        const callMcp = async (method: string, params?: Record<string, unknown>) =>
          (
            await app.inject({
              method: 'POST',
              url: '/mcp',
              headers: { authorization: `Bearer ${spec.token}`, accept: 'application/json, text/event-stream' },
              payload: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
            })
          ).json().result;
        const tools = (await callMcp('tools/list')).tools as { name: string }[];
        assert.equal(tools.some((t) => t.name === 'git_commit'), true);

        writeFileSync(join(spec.workDir, 'Grapple.cs'), 'public float Speed = 12.5f;\n');
        const res = await callMcp('tools/call', {
          name: 'git_commit',
          arguments: { caseId, message: 'Increase grapple speed by 25%', paths: ['Grapple.cs'] },
        });
        assert.equal(res.isError, undefined, res.content?.[0]?.text);
        committedSha = String(res.structuredContent?.commit ?? '');
        assert.match(committedSha, /^[0-9a-f]{40}$/);
        return { result: `Committed ${committedSha}` };
      };
      const started = await appServices.runs.start({ caseId, agentId: 'implementer', repo: 'acme/game', task: 'Tune grapple.', by: TEST_SETUP });
      await appServices.runs.settled();
      const done = await appServices.runs.get(started.id);
      assert.equal(done.status, 'succeeded', done.error ?? '');
      assert.match(committedSha, /^[0-9a-f]{40}$/);
      assert.equal(git(workspace.workingCopyOf('acme/game'), 'cat-file', '-t', committedSha), 'commit');
    } finally {
      await app.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
