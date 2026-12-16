import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { defaultCatalog, GitWorkspace, GithubApi, GithubConnector } from '@trimtab/connectors';
import { commitsIn, type Action, type JsonObject } from '@trimtab/core';
import { syncPullRequestHead } from '@trimtab/db';
import { loadConfig } from '../src/config.ts';
import { resetDemo } from '../src/demo-reset.ts';
import { IssueWatcher } from '../src/github/issue-watcher.ts';
import { PullRequestWatcher } from '../src/github/pull-request-watcher.ts';
import { createServices, DEFAULT_RUNNER_OPTIONS, type Services } from '../src/services/index.ts';
import { DEFAULT_CONTAINER_SANDBOX } from '../src/runner/container-sandbox.ts';
import { ScriptedLauncher, testRole } from './scripted-launcher.ts';
import { FAKE_GITHUB_TOKEN, FakeGithub } from './fake-github.ts';
import { apiClient, useTestApp, fixedPolicy, interruptCompletion } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const REPO = 'acme/app';

let github: FakeGithub;
let dir: string;
let workingCopy: string;
let remoteRoot: string;
let services: Services;
let watcher: PullRequestWatcher;
let caseId: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
}

/** Commits a change in Trimtab's working copy, as an agent would, and returns the commit's SHA. */
function commit(file: string, content: string, branch = 'agent/fix'): string {
  git(workingCopy, 'checkout', '-q', '-B', branch);
  writeFileSync(join(workingCopy, file), content);
  git(workingCopy, 'add', file);
  git(workingCopy, 'commit', '-q', '-m', `Change ${file}`);
  return git(workingCopy, 'rev-parse', 'HEAD');
}

function remoteHead(branch: string): string | null {
  return git(join(remoteRoot, 'acme', 'app.git'), 'for-each-ref', '--format=%(objectname)', `refs/heads/${branch}`) || null;
}

before(async () => {
  github = new FakeGithub();
  await github.start();
});
after(() => github.stop());

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'trimtab-github-'));
  remoteRoot = join(dir, 'remote');
  const remote = join(remoteRoot, 'acme', 'app.git');
  mkdirSync(remote, { recursive: true });
  git(remote, 'init', '-q', '--bare', '-b', 'main');
  workingCopy = join(dir, 'workspaces', 'acme', 'app');
  mkdirSync(workingCopy, { recursive: true });
  git(workingCopy, 'init', '-q', '-b', 'main');
  git(workingCopy, 'config', 'user.name', 'Implementer');
  git(workingCopy, 'config', 'user.email', 'implementer@trimtab.test');
  git(workingCopy, 'config', 'core.autocrlf', 'false');
  const base = commit('README.md', '# App\n', 'main');
  git(workingCopy, 'push', '-q', remote, `${base}:refs/heads/main`);

  github.pulls.clear();
  github.issues.clear();
  github.comments.clear();
  github.reviewComments.clear();
  github.reviews.clear();
  github.pullFiles.clear();
  github.pullCommits.clear();
  github.checkRuns.clear();
  github.commitStatuses.clear();
  github.rejectSelfReview = false;
  github.requests.length = 0;
  github.gitRoot = null;

  const connector = new GithubConnector({
    token: FAKE_GITHUB_TOKEN,
    repos: [REPO],
    workspaceDir: join(dir, 'workspaces'),
    apiUrl: github.url,
    gitUrl: remoteRoot.replaceAll('\\', '/'),
  });
  const githubApi = new GithubApi({ token: FAKE_GITHUB_TOKEN, baseUrl: github.url });
  services = createServices(context.pool, fixedPolicy(context.policy), { catalog: defaultCatalog([connector]), githubApi });
  watcher = new PullRequestWatcher(githubApi, services.pullRequests, {
    pollMs: 60_000,
    onError: (error) => assert.fail(String(error)),
  });
  await api.registerAgent('implementer');
  caseId = (await api.openCase()).id;
});

test.afterEach(() => rmSync(dir, { recursive: true, force: true }));

const pause = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Proposes an action (the test policy approves T1 on its own, the rest after an approver) and executes it. */
async function carryOut(type: string, target: JsonObject, payload: JsonObject): Promise<Action> {
  const proposed = await services.actions.propose({ caseId, agentId: 'implementer', type, target, payload, reason: 'Test.' });
  if (proposed.status === 'queued') await services.actions.decide(proposed.id, { revision: proposed.revision, approve: true, by: { type: 'human', id: 'approver' } });
  await services.execution.drain();
  return services.actions.get(proposed.id);
}

async function interrupted(type: string, target: JsonObject, payload: JsonObject) {
  const action = await services.actions.propose({ caseId, agentId: 'implementer', type, target, payload, reason: 'Test.' });
  if (action.status === 'queued') await services.actions.decide(action.id, {
    revision: action.revision, approve: true, by: { type: 'human', id: 'approver' },
  });
  await interruptCompletion(context.pool, services, action.id);
  return action;
}

for (const copied of [false, true]) {
  test(copied ? 'a copied comment marker cannot confirm delivery' : 'an interrupted comment is verified without posting again', async () => {
    const action = await interrupted('pr.comment', { repo: REPO, pr: 1 }, { body: 'Review complete.' });
    const comment = github.comments.get(REPO + '#1')?.[0];
    assert.ok(comment);
    if (copied) comment.user.login = 'someone-else';
    await services.execution.drain();
    const settled = await services.actions.get(action.id);
    assert.equal(settled.status, copied ? 'failed' : 'executed');
    assert.equal(settled.execution?.reconciliation, copied ? 'required' : null);
    assert.equal(settled.execution?.attempts, 1);
    if (!copied) assert.equal(settled.execution?.result?.commentId, comment.id);
    assert.equal(github.requests.filter(path => path.startsWith('POST ')).length, 1);
    assert.ok(github.requests.includes('GET /user'));
  });
}

test('a tracked pull request provides a receipt for its own interrupted action', async () => {
  const action = await interrupted('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Fix' });
  await services.execution.drain();
  const settled = await services.actions.get(action.id);
  assert.equal(settled.status, 'executed');
  assert.equal(settled.execution?.result?.number, 1);
  assert.equal(github.requests.filter(path => path.startsWith('POST ')).length, 1);
});

test('an interrupted Git push needs a decision even if the branch now exists', async () => {
  const sha = commit('interrupted.txt', 'one');
  const action = await interrupted('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: sha });
  await services.execution.drain();
  const settled = await services.actions.get(action.id);
  assert.equal(settled.execution?.reconciliation, 'required');
  assert.equal(settled.execution?.attempts, 1);
});

test('git.push pushes exactly the named commit, not what was committed after the proposal', async () => {
  const first = commit('feature.txt', 'one');
  const proposed = await services.actions.propose({
    caseId,
    agentId: 'implementer',
    type: 'git.push',
    target: { repo: REPO, branch: 'agent/fix' },
    payload: { commit: first },
    reason: 'Test.',
  });
  commit('feature.txt', 'two, committed while the push waited');
  await services.execution.drain();

  const pushed = await services.actions.get(proposed.id);
  assert.equal(pushed.status, 'executed', JSON.stringify(pushed.execution));
  assert.equal(remoteHead('agent/fix'), first);
  assert.equal(pushed.execution?.result?.summary, `Pushed ${first.slice(0, 7)} to acme/app:agent/fix`);
});

test('pushing a commit that is there already succeeds without pushing; one that would rewrite the branch fails', async () => {
  const first = commit('feature.txt', 'one');
  await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: first });
  const again = await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: first });
  assert.match(String(again.execution?.result?.summary), /\(already there\)$/);

  // A commit on another line of history: pushing it would drop `first` from the branch.
  git(workingCopy, 'checkout', '-q', 'main');
  const sideways = commit('other.txt', 'elsewhere', 'agent/other');
  const rewrite = await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: sideways });
  assert.equal(rewrite.status, 'failed');
  assert.match(String(rewrite.execution?.error), /git push failed/);
  assert.equal(remoteHead('agent/fix'), first, 'never forced');
});

test('pushes of unknown commits or to repositories Trimtab may not touch fail with a reason', async () => {
  const unknown = await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: 'b'.repeat(40) });
  assert.match(String(unknown.execution?.error), /is not in Trimtab's working copy of acme\/app/);
  const other = await carryOut('git.push', { repo: 'acme/secret', branch: 'agent/fix' }, { commit: 'b'.repeat(40) });
  assert.equal(String(other.execution?.error), 'Trimtab may not act on repository "acme/secret"; configured: acme/app');
  for (const failed of [unknown, other]) assert.doesNotMatch(JSON.stringify(failed), new RegExp(FAKE_GITHUB_TOKEN));
});

test('pr.open opens a draft naming agent and case, tracks it with the case, and reuses an open one', async () => {
  const opened = await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Fix the export', body: 'Closes the gap.' });
  assert.equal(opened.status, 'executed', JSON.stringify(opened.execution));
  const [pull] = github.pulls.get(REPO) ?? [];
  assert.equal(pull?.draft, true);
  assert.match(pull?.body ?? '', /^Closes the gap\.\n\n---\nProposed by agent implementer in Trimtab case TT-\d+\.$/);

  const again = await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Fix the export' });
  assert.match(String(again.execution?.result?.summary), /\(was open already\)$/);
  assert.equal(github.pulls.get(REPO)?.length, 1);

  const tracked = await services.pullRequests.ofCase(caseId);
  assert.deepEqual(
    tracked.map((p) => [p.repo, p.number, p.state, p.openedByActionId]),
    [[REPO, 1, 'open', opened.id]],
  );
  const audit = await api.auditEntries();
  assert.equal(audit.filter((e) => e.eventType === 'pull_request.tracked').length, 1);
});

test('pr.comment marks its comment, so a retried execution doesn\'t comment twice', async () => {
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Fix' });
  const comment = await carryOut('pr.comment', { repo: REPO, pr: 1 }, { body: 'Addressed the review.' });
  assert.equal(comment.status, 'executed');
  const connector = services.actions.catalog.connectorFor('pr.comment');
  // A retry after a crash between posting and recording the result.
  await connector.execute(comment, {} as never);
  const comments = github.comments.get(`${REPO}#1`) ?? [];
  assert.equal(comments.length, 1);
  assert.equal(comments[0]?.body, `Addressed the review.\n\n<!-- trimtab-action:${comment.id} -->`);
});

test('merging a draft makes it ready and a duplicate proposal never asks for approval again', async () => {
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Fix' });
  assert.equal(github.pulls.get(REPO)?.[0]?.draft, true);
  const merged = await carryOut('pr.merge', { repo: REPO, pr: 1, base: 'main', headSha: 'a'.repeat(40) }, { method: 'squash' });
  assert.equal(merged.status, 'executed', JSON.stringify(merged.execution));
  assert.equal(merged.execution?.result?.summary, 'Merged acme/app#1 (squash)');
  const again = await services.actions.propose({ caseId, agentId: 'implementer', type: 'pr.merge',
    target: merged.target, payload: {}, reason: 'Retry' });
  assert.equal(await services.actions.readyForNotice(again), false);
  await assert.rejects(services.actions.decide(again.id, {
    revision: again.revision, approve: true, by: { type: 'human', id: 'approver' },
  }), /already merged/);
});

test('the watcher files comments, reviews and the merge into the case, once, and then stops watching', async () => {
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Fix' });
  const ready = await carryOut('pr.comment', { repo: REPO, pr: 1 }, { body: 'Ready for review.' });
  // Apart in time, so the order of events is defined.
  github.review(REPO, 1, 'reviewer', 'CHANGES_REQUESTED', 'Please add a test.');
  await pause();
  github.lineComment(REPO, 1, 'reviewer', 'src/export.ts', 12, 'Off by one.');
  await pause();
  github.comment(REPO, 1, 'maintainer', 'Looks close.');

  assert.equal(await watcher.pollOnce(), 4);
  assert.equal(await watcher.pollOnce(), 0, 'polling twice stores nothing twice');

  github.review(REPO, 1, 'reviewer', 'APPROVED', '');
  await pause();
  github.merge(REPO, 1, 'maintainer');
  assert.equal(await watcher.pollOnce(), 2);
  assert.deepEqual(await services.pullRequests.open(), [], 'a merged pull request is no longer polled');

  const [pull] = await services.pullRequests.ofCase(caseId);
  assert.equal(pull?.state, 'merged');
  assert.deepEqual(
    pull?.events.map((e) => [e.kind, e.author, e.body]),
    [
      ['comment', 'trimtab-bot', 'Ready for review.'],
      ['review', 'reviewer', 'Changes requested: Please add a test.'],
      ['comment', 'reviewer', 'src/export.ts:12: Off by one.'],
      ['comment', 'maintainer', 'Looks close.'],
      ['review', 'reviewer', 'Approved'],
      ['merged', 'maintainer', ''],
    ],
  );

  const audit = (await api.auditEntries()).filter((e) => e.eventType.startsWith('pull_request.') && e.eventType !== 'pull_request.tracked');
  assert.deepEqual(
    audit.map((e) => e.eventType),
    ['pull_request.comment', 'pull_request.review', 'pull_request.comment', 'pull_request.comment', 'pull_request.review', 'pull_request.merged'],
  );
  assert.equal(audit[0]?.payload.fromTrimtab, true, "the agent's own comment is marked");
  assert.equal(audit[0]?.payload.actionId, ready.id, 'and names its action');
  assert.equal(pull?.events[0]?.fromTrimtab, true);
  assert.equal(audit[1]?.actor.id, 'github');
  assert.match(String(audit[1]?.payload.bodySha256), /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(audit), /Please add a test/, 'texts stay out of the audit log');
  assert.equal((await api.verify()).ok, true);

  const response = await api.inject({ method: 'GET', url: `/api/cases/${caseId}/pull-requests` }, 'auditor');
  assert.equal(response.json()[0].events.length, 6);
});

test('a disposable checkout shares no Git metadata or remote with the host', async () => {
  const workspace = new GitWorkspace({ token: FAKE_GITHUB_TOKEN, workspaceDir: join(dir, 'workspaces'), gitUrl: remoteRoot.replaceAll('\\', '/') });
  const checkout = join(dir, 'standalone');
  await workspace.addIsolatedCheckout(REPO, checkout, 'agent/disposable');
  assert.equal(git(checkout, 'rev-parse', '--git-common-dir'), '.git');
  assert.equal(git(checkout, 'remote'), '');
  assert.equal(git(checkout, 'rev-parse', 'HEAD'), remoteHead('main'));
  assert.equal(git(workingCopy, 'branch', '--list', 'agent/disposable'), '');
});

test('isolated PR inspection pins the exact remote head even when another branch is checked out', async () => {
  const workspace = new GitWorkspace({ token: FAKE_GITHUB_TOKEN, workspaceDir: join(dir, 'workspaces'), gitUrl: remoteRoot.replaceAll('\\', '/') });
  const headSha = commit('change.txt', 'for review');
  git(workingCopy, 'push', '-q', workspace.remoteOf(REPO), headSha + ':refs/pull/42/head');
  const checkout = join(dir, 'review');
  const pull = { pr: 42, headSha };
  await workspace.addIsolatedCheckout(REPO, checkout, 'agent/review', pull);
  assert.equal(git(checkout, 'rev-parse', 'HEAD'), headSha);
  assert.equal(git(checkout, 'remote'), '');
  assert.equal(git(checkout, 'rev-list', '--count', 'HEAD'), '1');
  const newer = commit('change.txt', 'later');
  git(workingCopy, 'push', '-q', workspace.remoteOf(REPO), newer + ':refs/pull/42/head');
  await assert.rejects(workspace.addIsolatedCheckout(REPO, join(dir, 'stale'), 'agent/review', pull), /head changed/);
});

test('a pull request worktree shares the object store, verifies headSha, and sets up origin/base for diffs and revisions', async () => {
  const workspace = new GitWorkspace({ token: FAKE_GITHUB_TOKEN, workspaceDir: join(dir, 'workspaces'), gitUrl: remoteRoot.replaceAll('\\', '/') });
  const headSha = commit('review-only.txt', 'inspect me', 'agent/task43-review');
  git(workingCopy, 'push', '-q', workspace.remoteOf(REPO), headSha + ':refs/pull/43/head');
  git(workingCopy, 'checkout', '-q', 'main');
  const roDir = join(dir, 'readonly-pr-review');
  await workspace.addPullWorktree(REPO, roDir, { pr: 43, base: 'main', headSha }, { readOnly: true });
  assert.equal(git(roDir, 'rev-parse', 'HEAD'), headSha);
  assert.match(git(roDir, 'diff', '--name-only', 'origin/main...HEAD'), /review-only\.txt/);
  assert.equal(git(roDir, 'rev-parse', '--git-common-dir').endsWith('.git'), true);
  await workspace.removeWorktree(REPO, roDir);

  const rwDir = join(dir, 'writable-pr-revise');
  await workspace.addPullWorktree(REPO, rwDir, { pr: 43, base: 'main', headSha }, { readOnly: false, branch: 'agent/task43-review' });
  assert.equal(git(rwDir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'agent/task43-review');
  assert.equal(git(rwDir, 'rev-parse', 'HEAD'), headSha);
  writeFileSync(join(rwDir, 'revision.txt'), 'revised\n');
  git(rwDir, 'add', 'revision.txt');
  git(rwDir, 'commit', '-q', '-m', 'Apply requested change');
  const revisedSha = git(rwDir, 'rev-parse', 'HEAD');
  assert.notEqual(revisedSha, headSha);
  // Because it is a linked worktree, the new commit is immediately reachable from Trimtab's working copy.
  assert.equal(await workspace.git(REPO, ['cat-file', '-t', revisedSha]), 'commit');
  await workspace.removeWorktree(REPO, rwDir);
});

test('a mandatory review keeps its case PR, rejects a different revision and ignores role sandbox overrides', async () => {
  const headSha = commit('change.txt', 'review this');
  git(workingCopy, 'push', '-q', join(remoteRoot, REPO + '.git'), headSha + ':refs/pull/1/head');
  git(workingCopy, 'checkout', '-q', 'main');
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Review' });
  const pull = (await services.pullRequests.ofCase(caseId))[0];
  assert.ok(pull);
  const by = { type: 'human', id: 'admin' } as const;
  await syncPullRequestHead(context.pool, pull.id, headSha, by);
  const launcher = new ScriptedLauncher();
  launcher.access = 'gateway';
  const role = testRole('reviewer', { workspace: true, tools: ['Read'], sandbox: 'host', sandboxImage: 'ignored' });
  const sandbox = { ...DEFAULT_CONTAINER_SANDBOX, required: true, enabled: true, network: 'test',
    image: 'runtime@sha256:' + 'f'.repeat(64), modelUrl: 'http://trimtab-model' };
  const worker = createServices(context.pool, fixedPolicy(context.policy), { runner: {
    ...DEFAULT_RUNNER_OPTIONS, sandbox, launchers: [launcher], roles: new Map([[role.id, role]]),
    repos: [REPO], runsDir: join(dir, 'runs'), workspace: new GitWorkspace({
      token: FAKE_GITHUB_TOKEN, workspaceDir: join(dir, 'workspaces'), gitUrl: remoteRoot.replaceAll('\\', '/'),
    }),
  } });
  launcher.script = async spec => {
    assert.equal(git(spec.workDir, 'rev-parse', 'HEAD'), headSha);
    assert.equal(spec.sandbox?.image, sandbox.image);
    const request = { agentId: role.id, caseId, runId: spec.runId, reason: 'Reviewed change' };
    await assert.rejects(worker.actions.propose({ ...request, type: 'git.push', target: { repo: REPO, branch: 'agent/fix' },
      payload: { commit: headSha } }), /write access/);
    await assert.rejects(worker.actions.propose({ ...request, type: 'pr.review', target: { repo: REPO, pr: 1 },
      payload: { commit: 'a'.repeat(40), verdict: 'approve', summary: 'Reviewed' } }), /checked out/);
    return { result: 'Reviewed ' + headSha };
  };
  const input = { agentId: role.id, caseId, task: 'Review the change', by };
  const started = await worker.runs.start(input);
  await worker.runs.settled();
  const done = await worker.runs.get(started.id);
  assert.equal(done.status, 'succeeded', done.error ?? '');
  assert.equal(done.workspace?.pull?.headSha, headSha);
  assert.equal(done.isolated, true);
  await assert.rejects(worker.runs.start({ ...input, pull: { repo: REPO, pr: 1, base: 'main', headSha: 'b'.repeat(40) } }), /changed/);
  await assert.rejects(worker.runs.start({ ...input, pr: 1, headSha: 'c'.repeat(40) }), /changed/);
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/second' }, { title: 'Another PR' });
  await assert.rejects(worker.runs.start(input), /Select a PR/);
  await assert.rejects(worker.runs.start({ ...input, pr: 3 }), /changed/);
  assert.equal(launcher.launches.length, 1);
  const selected = await worker.runs.start({ ...input, pr: 1, headSha });
  await worker.runs.settled();
  assert.equal((await worker.runs.get(selected.id)).status, 'succeeded');
  assert.equal(selected.workspace?.pull?.pr, 1);
});

test('a verified isolated commit survives checkout removal and only the approved SHA reaches the remote', async () => {
  const workspace = new GitWorkspace({ token: FAKE_GITHUB_TOKEN, workspaceDir: join(dir, 'workspaces'), gitUrl: remoteRoot.replaceAll('\\', '/') });
  const checkout = join(dir, 'coding');
  const branch = 'agent/isolated';
  const base = await workspace.addIsolatedCheckout(REPO, checkout, branch);
  writeFileSync(join(checkout, 'feature.txt'), 'reviewed');
  git(checkout, 'add', '.');
  git(checkout, '-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Isolated change');
  const sha = git(checkout, 'rev-parse', 'HEAD');
  const bundle = execFileSync('git', ['bundle', 'create', '--version=2', '-', 'HEAD', '^' + base], { cwd: checkout });
  const stage = (from: string, commit: string, bytes: Buffer) => workspace.importIsolatedCommit(REPO, from, commit, bytes);
  await assert.rejects(stage(base, 'a'.repeat(40), bundle), /commit/);
  await assert.rejects(stage('b'.repeat(40), sha, bundle), /base/);
  await assert.rejects(stage(base, sha, bundle.subarray(0, -10)), /bundle/);
  assert.throws(() => git(workingCopy, 'cat-file', '-e', sha));
  await stage(base, sha, bundle);
  rmSync(checkout, { recursive: true, force: true });
  assert.equal(remoteHead(branch), null);
  assert.equal(git(workingCopy, 'branch', '--list', branch), '');
  const pushed = await carryOut('git.push', { repo: REPO, branch }, { commit: sha });
  assert.equal(pushed.status, 'executed', pushed.execution?.error ?? '');
  assert.equal(remoteHead(branch), sha);
});

test('resetting the working copy drops agent branches and leftover worktrees, and follows the remote', async () => {
  const workspace = new GitWorkspace({ token: FAKE_GITHUB_TOKEN, workspaceDir: join(dir, 'workspaces'), gitUrl: remoteRoot.replaceAll('\\', '/') });
  commit('feature.txt', 'one', 'agent/tt-1');
  git(workingCopy, 'checkout', '-q', 'main');
  await workspace.addWorktree(REPO, join(dir, 'runs', 'left-over'), 'agent/tt-2');

  assert.deepEqual(await workspace.resetToRemote(REPO), ['agent/tt-1', 'agent/tt-2']);
  assert.equal(git(workingCopy, 'worktree', 'list').split('\n').length, 1);
  assert.equal(git(workingCopy, 'branch', '--list', 'agent/*'), '');
  assert.equal(git(workingCopy, 'rev-parse', 'HEAD'), remoteHead('main'));
});

test('the demo reset refuses databases that are not demo databases', async () => {
  const config = { ...loadConfig({}), databaseUrl: 'postgres://trimtab:trimtab@localhost:5432/trimtab' };
  await assert.rejects(
    resetDemo({ config, by: { type: 'system', id: 'cli' }, resetMain: false, log: () => undefined }),
    /only works on a database whose name ends in _demo/,
  );
});

test('undoing on GitHub: a push goes back or away, a pull request closes, a comment is deleted', async () => {
  const approver = { type: 'human' as const, id: 'approver' };
  const undo = async (action: { id: string }) => {
    const proposed = await services.undo.undo(action.id, 'Wrong turn.', approver);
    await services.execution.drain();
    return services.actions.get(proposed.id);
  };

  const first = commit('feature.txt', 'one');
  const created = await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: first });
  const second = commit('feature.txt', 'two');
  const advanced = await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: second });
  const back = await undo(advanced);
  assert.deepEqual([back.status, back.execution?.result?.summary], ['executed', `acme/app:agent/fix back to ${first.slice(0, 7)}`]);
  assert.equal(remoteHead('agent/fix'), first);
  assert.equal((await undo(created)).status, 'executed');
  assert.equal(remoteHead('agent/fix'), null, 'a branch the push created is deleted');

  // Someone pushed on top since: the undo refuses instead of losing their commit.
  const third = commit('feature.txt', 'three');
  const pushed = await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: third });
  const theirs = commit('feature.txt', 'theirs');
  git(workingCopy, 'push', '-q', join(remoteRoot, 'acme', 'app.git'), `${theirs}:refs/heads/agent/fix`);
  const refused = await undo(pushed);
  assert.equal(refused.status, 'failed');
  assert.match(String(refused.execution?.error), /agent\/fix is no longer at .{7}; someone pushed since, so undo it by hand/);
  assert.equal(remoteHead('agent/fix'), theirs);

  const opened = await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Fix' });
  const comment = await carryOut('pr.comment', { repo: REPO, pr: 1 }, { body: 'Done.' });
  assert.equal((await undo(comment)).execution?.result?.summary, 'Deleted the comment on acme/app#1');
  assert.equal(github.comments.get(`${REPO}#1`)?.length, 0);
  assert.equal((await undo(opened)).execution?.result?.summary, 'Closed acme/app#1');
  assert.equal(github.pulls.get(REPO)?.[0]?.state, 'closed');

  assert.equal(services.actions.catalog.canUndo('pr.merge'), true);
  assert.equal(services.actions.reversible('pr.merge'), false, 'a revert commit answers a merge; the merge stays in the history');
});

test('a push records the commits it brought to the branch, newest first, for the timeline to link', async () => {
  const first = commit('feature.txt', 'one');
  const second = commit('feature.txt', 'two');
  const created = await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: second });
  const commits = commitsIn(created.execution?.result);
  assert.deepEqual(
    commits.map((c) => [c.repo, c.sha, c.subject, c.author, c.url]),
    [
      [REPO, second, 'Change feature.txt', 'Implementer', null],
      [REPO, first, 'Change feature.txt', 'Implementer', null],
    ],
    'what is not on main yet; no web address for a local remote',
  );
  assert.ok(commits.every((c) => c.committedAt !== null));

  const third = commit('other.txt', 'three');
  const advanced = await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: third });
  assert.deepEqual(
    commitsIn(advanced.execution?.result).map((c) => c.sha),
    [third],
    'only what the branch did not have',
  );
});

test('undoing a merge pushes a revert onto base; a retry finds it, and a revert that conflicts fails with the reason', async () => {
  github.gitRoot = remoteRoot;
  const remote = join(remoteRoot, 'acme', 'app.git');
  const approver = { type: 'human' as const, id: 'approver' };
  const undo = async (action: { id: string }) => {
    const proposed = await services.undo.undo(action.id, 'It broke the export.', approver);
    // The shipped policy rates a revert on base like the merge: T2, a person approves it.
    if (proposed.status === 'queued') await services.actions.decide(proposed.id, { revision: proposed.revision, approve: true, by: { type: 'human', id: 'second-approver' } });
    await services.execution.drain();
    return services.actions.get(proposed.id);
  };
  const before = remoteHead('main');
  const fix = commit('feature.txt', 'fixed');
  await carryOut('git.push', { repo: REPO, branch: 'agent/fix' }, { commit: fix });
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Fix' });
  const merged = await carryOut('pr.merge', { repo: REPO, pr: 1, base: 'main', headSha: 'a'.repeat(40) }, { method: 'merge' });
  assert.equal(merged.status, 'executed', JSON.stringify(merged.execution));
  const mergeCommit = remoteHead('main');
  assert.deepEqual(
    commitsIn(merged.execution?.result).map((c) => [c.sha, c.subject]),
    [[mergeCommit, 'Merge pull request #1']],
  );

  const reverted = await undo(merged);
  assert.equal(reverted.status, 'executed', JSON.stringify(reverted.execution));
  const revert = String(remoteHead('main'));
  assert.equal(reverted.execution?.result?.summary, `Reverted acme/app#1 on main with ${revert.slice(0, 7)}`);
  assert.equal(git(remote, 'rev-parse', `${revert}^`), mergeCommit, 'on top of the merge, not instead of it');
  assert.equal(git(remote, 'rev-parse', `${revert}^{tree}`), git(remote, 'rev-parse', `${before}^{tree}`), 'the code is as before the merge');
  assert.ok(git(remote, 'log', '-1', '--format=%B', revert).includes(`Trimtab-Reverts-Action: ${merged.id}`));
  assert.deepEqual(
    commitsIn(reverted.execution?.result).map((c) => c.sha),
    [revert],
  );

  // Carried out again, as after a crash: the revert is found, not made twice.
  const again = await services.actions.catalog.connectorFor('pr.merge.undo').compensate?.(merged, {} as never, reverted);
  assert.match(String(again?.summary), /\(pushed before a retry\)$/);
  assert.equal(remoteHead('main'), revert);

  // A second pull request, squashed, and a change to the same line on main after it was merged.
  git(workingCopy, 'fetch', '-q', remote, 'main');
  git(workingCopy, 'checkout', '-q', '-B', 'agent/next', 'FETCH_HEAD');
  const next = commit('feature.txt', 'next', 'agent/next');
  await carryOut('git.push', { repo: REPO, branch: 'agent/next' }, { commit: next });
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/next' }, { title: 'Next' });
  const squashed = await carryOut('pr.merge', { repo: REPO, pr: 2, base: 'main', headSha: 'a'.repeat(40) }, { method: 'squash' });
  assert.equal(squashed.status, 'executed', JSON.stringify(squashed.execution));
  git(workingCopy, 'fetch', '-q', remote, 'main');
  git(workingCopy, 'checkout', '-q', '-B', 'hotfix', 'FETCH_HEAD');
  const hotfix = commit('feature.txt', 'hotfix on top', 'hotfix');
  git(workingCopy, 'push', '-q', remote, `${hotfix}:refs/heads/main`);
  const conflicting = await undo(squashed);
  assert.equal(conflicting.status, 'failed');
  assert.match(String(conflicting.execution?.error), /Reverting conflicts with what changed on main since the merge; revert it by hand/);
  assert.equal(remoteHead('main'), hotfix, 'nothing pushed');
});

test('issue.comment and issue.close act on GitHub issues and can be undone cleanly', async () => {
  await api.registerAgent('intake');
  const issue = github.openIssue(REPO, 'octocat', 'Broken dark mode', 'Contrast is too low.');

  const comment = await carryOut('issue.comment', { repo: REPO, issue: issue.number }, { body: 'Investigating this now.' });
  assert.equal(comment.status, 'executed', JSON.stringify(comment.execution));
  assert.equal(github.comments.get(`${REPO}#${issue.number}`)?.length, 1);

  // Retrying issue.comment finds the marked comment instead of posting twice.
  const connector = services.actions.catalog.connectorFor('issue.comment');
  const retry = await connector.execute(comment, {} as never);
  assert.match(retry.summary, /\(posted before a retry\)$/);
  assert.equal(github.comments.get(`${REPO}#${issue.number}`)?.length, 1);

  const closed = await services.actions.propose({
    caseId,
    agentId: 'intake',
    type: 'issue.close',
    target: { repo: REPO, issue: issue.number },
    payload: { comment: 'Fixed in the latest release.' },
    reason: 'Closing resolved issue.',
  });
  await services.execution.drain();
  const executedClose = await services.actions.get(closed.id);
  assert.equal(executedClose.status, 'executed', JSON.stringify(executedClose.execution));
  assert.equal(issue.state, 'closed');
  assert.equal(github.comments.get(`${REPO}#${issue.number}`)?.length, 2);

  // Undoing issue.comment deletes it; undoing issue.close reopens the issue.
  const approver = { type: 'human' as const, id: 'approver' };
  const undoComment = await services.undo.undo(comment.id, 'Wrong issue', approver);
  const undoClose = await services.undo.undo(executedClose.id, 'Still reproduces', approver);
  await services.execution.drain();
  assert.equal((await services.actions.get(undoComment.id)).status, 'executed');
  assert.equal((await services.actions.get(undoClose.id)).status, 'executed');
  assert.equal(github.comments.get(`${REPO}#${issue.number}`)?.length, 1);
  assert.equal(issue.state, 'open');
});

test('the issue watcher syncs labeled issues and comments into cases without duplicating or picking up pull requests', async () => {
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Open PR that must be ignored' });
  const synced = github.openIssue(REPO, 'alice', 'Add keyboard shortcuts', 'Please add j/k navigation.', ['trimtab', 'ux']);
  github.openIssue(REPO, 'bob', 'Unlabeled issue', 'Should be skipped by the filter.', ['ux']);
  github.comment(REPO, synced.number, 'alice', 'Also support "a" to approve.');

  const issueWatcher = new IssueWatcher(
    new GithubApi({ token: FAKE_GITHUB_TOKEN, baseUrl: github.url }),
    services.cases,
    services.messages,
    { repos: [REPO], labels: ['trimtab'], pollMs: 60_000, onError: (error) => assert.fail(String(error)) },
  );

  assert.equal(await issueWatcher.pollOnce(), 2, '1 new case + 1 new comment');
  assert.equal(await issueWatcher.pollOnce(), 0, 'idempotent on re-poll');

  const allCases = await services.cases.list();
  const issueCase = allCases.find((candidate) => candidate.externalRef === `${REPO}#${synced.number}`);
  assert.ok(issueCase, 'synced issue opened a case');
  assert.equal(issueCase.source, 'github');
  assert.equal(issueCase.title, 'Add keyboard shortcuts');
  assert.equal(allCases.some((candidate) => candidate.title === 'Unlabeled issue'), false);

  const messages = await services.messages.ofCase(issueCase.id);
  assert.equal(messages.length, 2);
  assert.equal(messages[0]?.text, 'Please add j/k navigation.');
  assert.equal(messages[0]?.from.address, 'alice');
  assert.equal(messages[1]?.text, 'Also support "a" to approve.');
  assert.equal(messages[1]?.direction, 'in');

  // An agent's own issue.comment is synced as outgoing with fromTrimtab=true and marker stripped.
  const agentComment = await services.actions.propose({
    caseId: issueCase.id,
    agentId: 'implementer',
    type: 'issue.comment',
    target: { repo: REPO, issue: synced.number },
    payload: { body: 'Working on shortcuts now.' },
    reason: 'Acknowledge issue.',
  });
  await services.execution.drain();
  assert.equal(await issueWatcher.pollOnce(), 1);

  const afterAgent = await services.messages.ofCase(issueCase.id);
  assert.equal(afterAgent.length, 3);
  assert.equal(afterAgent[2]?.text, 'Working on shortcuts now.');
  assert.equal(afterAgent[2]?.direction, 'out');

  const audit = await api.auditEntries();
  const issueCommentAudits = audit.filter((entry) => entry.eventType === 'issue.comment' && entry.caseId === issueCase.id);
  assert.equal(issueCommentAudits.length, 2);
  assert.equal(issueCommentAudits[1]?.payload.fromTrimtab, true);
  assert.equal(issueCommentAudits[1]?.payload.actionId, agentComment.id);
  // Syncing GitHub issues must not emit email `message.received` entries.
  assert.equal(audit.filter((entry) => entry.eventType === 'message.received' && entry.caseId === issueCase.id).length, 0);
});

test('in-console PR inspection returns files, unified diffs, commits, and CI checks; human reviews record under the human actor', async () => {
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/fix' }, { title: 'Add dash immunity', body: 'Implements invulnerability frames.' });
  const [tracked] = await services.pullRequests.ofCase(caseId);
  assert.ok(tracked);

  const headSha = 'a'.repeat(40);
  github.pullFiles.set(`${REPO}#1`, [
    {
      filename: 'src/player.ts',
      status: 'modified',
      additions: 2,
      deletions: 1,
      changes: 3,
      patch: '@@ -10,3 +10,4 @@\n function takeDamage(player) {\n-  player.hp -= 1;\n+  if (player.isDashing) return;\n+  player.hp -= 1;\n }',
    },
  ]);
  github.pullCommits.set(`${REPO}#1`, [
    { sha: headSha, commit: { message: 'Ignore damage during dash', author: { name: 'Implementer', date: '2026-12-10T10:00:00Z' } }, author: { login: 'implementer' } },
  ]);
  github.checkRuns.set(`${REPO}@${headSha}`, [
    { id: 1, name: 'CI / test', status: 'completed', conclusion: 'success', html_url: 'https://github.com/acme/app/runs/1', output: { title: '42 passed' } },
  ]);
  github.commitStatuses.set(`${REPO}@${headSha}`, [
    { id: 2, context: 'lint', state: 'success', description: 'Clean', target_url: null },
  ]);

  const inspected = await services.pullRequests.inspect(tracked.id);
  assert.equal(inspected.live, true);
  assert.equal(inspected.title, 'Add dash immunity');
  assert.equal(inspected.changedFiles, 1);
  assert.equal(inspected.additions, 2);
  assert.equal(inspected.deletions, 1);
  assert.equal(inspected.files[0]?.filename, 'src/player.ts');
  assert.match(inspected.files[0]?.patch ?? '', /if \(player\.isDashing\) return;/);
  assert.equal(inspected.commits.length, 1);
  assert.equal(inspected.checks.length, 2);
  assert.equal(inspected.checksOverall, 'passing');

  const summary = await services.pullRequests.inspect(tracked.id, false);
  assert.equal(summary.files[0]?.patch, null);
  await assert.rejects(services.pullRequests.submitReview(tracked.id, {
    headSha: 'b'.repeat(40), verdict: 'approve', body: 'Old view', by: { type: 'human', id: 'approver' },
  }), /current commit/);

  // Human submits a review requesting changes from Trimtab.
  const pending = await services.actions.propose({ caseId, agentId: 'implementer', type: 'pr.merge',
    target: { repo: REPO, pr: 1, base: 'main', headSha }, payload: {}, reason: 'Ready to review' });
  const reviewEvent = await services.pullRequests.submitReview(tracked.id, {
    headSha, verdict: 'changes_requested',
    body: 'Please add a unit test for dash end.',
    by: { type: 'human', id: 'approver' },
  });
  assert.equal(reviewEvent.kind, 'review');
  assert.equal((await services.actions.get(pending.id)).status, 'rejected');
  assert.equal((await services.cases.list()).find(item => item.id === caseId)?.changesRequested, true);
  assert.equal(reviewEvent.author, 'approver');
  assert.match(reviewEvent.body, /Changes requested: Please add a unit test/);
  await assert.rejects(services.pullRequests.submitReview(tracked.id, {
    headSha, verdict: 'approve', body: 'Old commit', by: { type: 'human', id: 'approver' },
  }), /Changes requested/);

  // Single-token fallback: when GitHub refuses self-review with 422, Trimtab posts only a comment.
  github.rejectSelfReview = true;
  const fallback = await services.pullRequests.submitReview(tracked.id, {
    headSha, verdict: 'changes_requested',
    body: 'Also cover a cancelled dash.',
    by: { type: 'human', id: 'approver' },
  });
  assert.equal(fallback.kind, 'comment');
  assert.equal(fallback.verdict, 'changes_requested');
  assert.equal(fallback.headSha, headSha);
  assert.match(fallback.body, /^Changes requested: Also cover a cancelled dash\./);
  assert.equal(github.comments.get(`${REPO}#1`)?.length, 1);

  const audit = await api.auditEntries();
  const humanReviews = audit.filter((entry) => entry.eventType === 'pull_request.review' && entry.actor.type === 'human');
  assert.equal(humanReviews.length, 1);
  assert.equal(humanReviews[0]?.payload.verdict, 'changes_requested');
  assert.ok(audit.some(entry => entry.eventType === 'pull_request.comment' && entry.actor.type === 'human'));
  const { events } = await services.cases.history(caseId);
  const feedback = events.filter(entry => entry.subjectId === tracked.id && entry.actor.type === 'human');
  assert.deepEqual(feedback.map(entry => [entry.kind, entry.verdict, entry.comment]), [
    ['pull_request.review', 'changes_requested', reviewEvent.body],
    ['pull_request.comment', 'changes_requested', fallback.body],
  ]);
  assert.doesNotMatch(JSON.stringify(humanReviews), /Please add a unit test/);

  // Role guard check over HTTP: auditor can inspect, cannot submit review.
  const inspectRes = await api.inject({ method: 'GET', url: `/api/pull-requests/${tracked.id}/inspect` }, 'auditor');
  assert.equal(inspectRes.statusCode, 200, inspectRes.body);
  const reviewForbidden = await api.inject({ method: 'POST', url: `/api/pull-requests/${tracked.id}/review`, payload: { verdict: 'comment', body: 'hi' } }, 'auditor');
  assert.equal(reviewForbidden.statusCode, 403);
});

test('pr.review records structured verdict against headSha, and pushing a new commit resets review status', async () => {
  await api.registerAgent('reviewer');
  const firstSha = commit('feature.ts', 'export const v = 1;\n', 'agent/review-flow');
  await carryOut('git.push', { repo: REPO, branch: 'agent/review-flow' }, { commit: firstSha });
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/review-flow' }, { title: 'Add feature', body: 'Initial version.' });

  const [initial] = await services.pullRequests.ofCase(caseId);
  assert.ok(initial);
  assert.equal(initial.reviewStatus, 'pending_review');

  await services.pullRequests.syncHead(initial.id, firstSha);
  // Reviewer submits structured approval via pr.review (T1, auto-approved under default policy).
  const reviewAction = await services.actions.propose({
    caseId,
    agentId: 'reviewer',
    type: 'pr.review',
    target: { repo: REPO, pr: 1 },
    payload: {
      verdict: 'approve',
      summary: 'Meets all acceptance criteria.',
      findings: ['Checked feature.ts:1 — clean and minimal.'],
      commit: firstSha,
    },
    reason: 'Completed automated review.',
  });
  assert.equal(reviewAction.status, 'approved');
  await services.execution.drain();

  const [reviewed] = await services.pullRequests.ofCase(caseId);
  assert.equal(reviewed?.reviewStatus, 'approved');
  assert.equal(reviewed?.reviewedHeadSha, firstSha);
  assert.equal(reviewed?.reviewedBy, 'reviewer');
  assert.equal(reviewed?.reviewSummary, 'Meets all acceptance criteria.');
  assert.equal(reviewed?.events.some((e) => e.kind === 'review' && e.verdict === 'approved' && e.fromTrimtab), true);

  // Pushing a newer commit to the PR's head branch resets reviewStatus to pending_review and emits pull_request.updated.
  const secondSha = commit('feature.ts', 'export const v = 2;\n', 'agent/review-flow');
  await carryOut('git.push', { repo: REPO, branch: 'agent/review-flow' }, { commit: secondSha });

  const [afterPush] = await services.pullRequests.ofCase(caseId);
  assert.equal(afterPush?.headSha, secondSha);
  assert.equal(afterPush?.reviewStatus, 'pending_review');
  const updatedAudit = (await api.auditEntries()).filter((e) => e.eventType === 'pull_request.updated');
  assert.deepEqual(updatedAudit.map(entry => entry.payload.headSha), [firstSha, secondSha]);

  const { recordAutomatedPullRequestReview } = await import('@trimtab/db');
  await recordAutomatedPullRequestReview(context.pool, {
    repo: REPO, number: 1, verdict: 'approved', headSha: firstSha, agentId: 'reviewer', actionId: reviewAction.id,
    externalId: 'late-review', body: 'Late review', summary: 'Old head', url: initial.url,
  }, { type: 'system', id: 'executor' });
  const [late] = await services.pullRequests.ofCase(caseId);
  assert.equal(late?.headSha, secondSha);
  assert.equal(late?.reviewStatus, 'pending_review');

  // Undoing pr.review deletes the comment on GitHub.
  const undone = await services.undo.undo(reviewAction.id, 'Clean up', { type: 'human', id: 'approver' });
  await services.execution.drain();
  const undoneResult = await services.actions.get(undone.id);
  assert.equal(undoneResult.status, 'executed');
  assert.equal((github.comments.get(`${REPO}#1`) ?? []).length, 0);
});

test('case traceability artifacts record ClickUp links, repo, branch with compare URL, PR, commits, and reviews', async () => {
  await api.registerAgent('reviewer');
  // Approver attaches a ClickUp link to a console-opened case; auditor is refused.
  const forbidden = await api.inject(
    { method: 'PATCH', url: `/api/cases/${caseId}`, payload: { url: 'https://app.clickup.com/t/86abc123', externalRef: 'clickup:86abc123' } },
    'auditor',
  );
  assert.equal(forbidden.statusCode, 403);

  const linked = await api.inject(
    { method: 'PATCH', url: `/api/cases/${caseId}`, payload: { url: 'https://app.clickup.com/t/86abc123', externalRef: 'clickup:86abc123' } },
    'approver',
  );
  assert.equal(linked.statusCode, 200, linked.body);

  const sha = commit('trace.ts', 'export const ok = true;\n', 'agent/trace');
  await carryOut('git.push', { repo: REPO, branch: 'agent/trace' }, { commit: sha });
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/trace' }, { title: 'Traceability test' });
  const rev = await services.actions.propose({
    caseId,
    agentId: 'reviewer',
    type: 'pr.review',
    target: { repo: REPO, pr: 1 },
    payload: { verdict: 'approve', summary: 'Clean.', commit: sha },
    reason: 'Approved.',
  });
  assert.equal(rev.status, 'approved');
  await services.execution.drain();
  await carryOut('pr.merge', { repo: REPO, pr: 1, base: 'main', headSha: 'a'.repeat(40) }, { method: 'squash' });

  const artifactsRes = await api.inject({ method: 'GET', url: `/api/cases/${caseId}/artifacts` }, 'auditor');
  assert.equal(artifactsRes.statusCode, 200, artifactsRes.body);
  const artifacts = artifactsRes.json<{ kind: string; label: string; url: string | null; meta: Record<string, unknown> }[]>();

  const ticket = artifacts.find((a) => a.kind === 'ticket');
  assert.equal(ticket?.url, 'https://app.clickup.com/t/86abc123');
  assert.equal(ticket?.meta.provider, 'ClickUp');

  const repoArt = artifacts.find((a) => a.kind === 'repo');
  assert.equal(repoArt?.label, REPO);
  assert.equal(repoArt?.url, `https://github.com/${REPO}`);

  const branchArt = artifacts.find((a) => a.kind === 'branch');
  assert.equal(branchArt?.label, 'agent/trace');
  assert.equal(branchArt?.url, `https://github.com/${REPO}/tree/agent/trace`);
  assert.equal(branchArt?.meta.compareUrl, `https://github.com/${REPO}/compare/main...agent/trace`);

  const prArt = artifacts.find((a) => a.kind === 'pull_request');
  assert.equal(prArt?.label, `${REPO}#1`);
  assert.equal(prArt?.meta.state, 'merged');

  assert.ok(artifacts.some((a) => a.kind === 'commit' && a.label === sha.slice(0, 7)));
  assert.ok(artifacts.some((a) => a.kind === 'review'));
  assert.ok((await api.auditEntries()).some((e) => e.eventType === 'case.updated'));
});

test('a change before approval or execution blocks the pinned merge and leaves the PR open', async () => {
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/revised' }, { title: 'Revised' });
  const pull = github.pulls.get(REPO)?.[0];
  assert.ok(pull);
  const target = { repo: REPO, pr: 1, base: 'main', headSha: 'a'.repeat(40) };
  const propose = () => services.actions.propose({
    caseId, agentId: 'implementer', type: 'pr.merge', target, payload: {}, reason: 'Reviewed change',
  });
  const approve = (action: Action) => services.actions.decide(action.id, {
    revision: action.revision, approve: true, by: { type: 'human', id: 'approver' },
  });
  const first = await propose();
  const second = await propose();
  await approve(first);
  pull.headSha = 'b'.repeat(40);
  await assert.rejects(approve(second), /fresh review/);
  await services.execution.drain();
  const failed = await services.actions.get(first.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.execution?.error ?? '', /fresh review/);
  assert.equal(pull.merged, false);
  assert.equal(pull.draft, true);
});

test('protected merges require trusted checks and an independent GitHub review at approval and execution', async () => {
  await carryOut('pr.open', { repo: REPO, base: 'main', head: 'agent/checks' }, { title: 'Checks' });
  const config = loadConfig({ TRIMTAB_PROTECTED_MERGES: JSON.stringify({
    [REPO]: { checks: { tests: 42 }, reviewers: ['independent'] },
  }) });
  const guarded = createServices(context.pool, fixedPolicy(context.policy), {
    config: { config, publicUrl: 'http://localhost:4100', anchorMinutes: 0 },
    catalog: defaultCatalog([services.actions.catalog.connectorFor('pr.merge')]), githubApi: new GithubApi({ token: FAKE_GITHUB_TOKEN, baseUrl: github.url }),
  });
  const headSha = 'a'.repeat(40);
  const propose = () => guarded.actions.propose({
    caseId, agentId: 'implementer', type: 'pr.merge', target: { repo: REPO, pr: 1, base: 'main', headSha }, payload: {}, reason: 'Release',
  });
  const automatic = createServices(context.pool, fixedPolicy({
    ...context.policy, rules: context.policy.rules.map(rule => rule.match === 'pr.merge' ? { ...rule, decision: 'allow' } : rule),
  }), {
    config: { config, publicUrl: 'http://localhost:4100', anchorMinutes: 0 },
    githubApi: new GithubApi({ token: FAKE_GITHUB_TOKEN, baseUrl: github.url }),
  });
  const held = await automatic.actions.propose({
    caseId, agentId: 'implementer', type: 'pr.merge', target: { repo: REPO, pr: 1, base: 'main', headSha }, payload: {}, reason: 'Auto',
  });
  assert.equal(held.status, 'queued');
  assert.match(held.riskReason ?? '', /trusted check/);
  const action = await propose();
  const approve = (item: Action) => guarded.actions.decide(item.id, {
    revision: item.revision, approve: true, by: { type: 'human', id: 'approver' },
  });
  for (const channel of ['console', 'email', 'slack', 'teams'] as const) {
    await assert.rejects(guarded.actions.decide(action.id, {
      revision: action.revision, approve: true, by: { type: 'human', id: 'approver' }, channel,
    }), /trusted check/);
  }
  const untracked = await guarded.actions.propose({
    caseId, agentId: 'implementer', type: 'pr.merge', target: { repo: REPO, pr: 999, base: 'main', headSha },
    payload: {}, reason: 'Untracked pull request',
  });
  await assert.rejects(approve(untracked), /fresh review/);
  const check = { id: 1, name: 'tests', status: 'completed', conclusion: 'success', html_url: null, head_sha: headSha, app: { id: 42 } };
  github.checkRuns.set(REPO + '@' + headSha, [check]);
  await assert.rejects(approve(action), /independent review/);
  const review = { id: 77, body: 'Reviewed', submitted_at: new Date().toISOString(), user: { login: 'independent' }, state: 'APPROVED', commit_id: headSha };
  github.reviews.set(REPO + '#1', [review]);
  await approve(action);
  check.conclusion = 'failure';
  await guarded.execution.drain();
  assert.equal((await guarded.actions.get(action.id)).status, 'failed');
  assert.equal(github.pulls.get(REPO)?.[0]?.merged, false);
  check.conclusion = 'success';
  const next = await propose();
  await approve(next);
  await guarded.execution.drain();
  assert.equal((await guarded.actions.get(next.id)).status, 'executed');
  assert.equal(github.pulls.get(REPO)?.[0]?.merged, true);
});
