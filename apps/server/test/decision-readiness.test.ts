import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { GitWorkspace } from '@trimtab/connectors';
import { parsePipeline } from '@trimtab/pipeline';
import { parsePolicy } from '@trimtab/policy';
import { createRun, finishRun, recordAutomatedPullRequestReview } from '@trimtab/db';
import { DEFAULT_RUNNER_OPTIONS } from '../src/services/agent-run-service.ts';
import { createServices } from '../src/services/index.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';
import { ScriptedLauncher, testRole } from './scripted-launcher.ts';
import { change, interceptDelivery, options, origin, ticket } from './implementation-fixture.ts';

const context = useTestApp(options);
const api = apiClient(context);
const by = { type: 'human', id: 'approver' } as const;
const pipeline = parsePipeline(readFileSync(new URL('../../../pipelines/customer-request.yaml', import.meta.url), 'utf8'));

async function proposed(t: TestContext, gated = true) {
  const { deliveries, callbacks } = interceptDelivery(t);
  const services = createServices(context.pool, options.policy, { catalog: options.catalog,
    callbacks: { sender: options.callbacks, pollMs: 60000, onError: error => assert.fail(String(error)) },
    ...(gated && { pipeline: { pipeline, pollMs: 60000, onError: error => assert.fail(String(error)) } }) });
  await services.callbacks.runOnce();
  await services.pipeline.runOnce();
  await api.registerAgent('implementer');
  const { case: { id: caseId } } = await services.cases.open({ ...ticket, openedBy: by });
  const { commit, ...target } = change;
  const proposal = { agentId: 'implementer', caseId, reason: 'Publish for review', target,
    payload: { commit, title: 'Date filter', draft: false } };
  const publish = await services.actions.propose({ ...proposal, type: 'github.pr.publish' });
  await services.execution.drain();
  const [pull] = await services.pullRequests.ofCase(caseId);
  assert.ok(pull);
  assert.equal(pull.headSha, commit);
  const merge = (sha = commit) => services.actions.propose({ ...proposal, type: 'github.pr.merge',
    target: { ...target, pr: pull.number }, payload: { ...proposal.payload, commit: sha }, callbackUrl: origin + '/resume/42' });
  const action = await merge();
  const review = (headSha = commit) => recordAutomatedPullRequestReview(context.pool, {
    repo: change.repo, number: pull.number, verdict: 'approved', headSha, summary: 'Ready', body: 'Ready',
    externalId: 'review:' + headSha, actionId: publish.id, agentId: 'reviewer', url: null,
  }, { type: 'system', id: 'executor' });
  const approve = () => services.actions.decide(action.id, { approve: true, by, revision: action.revision });
  const summary = async () => (await services.cases.list()).find(item => item.id === caseId);
  return { services, caseId, pull, action, review, approve, summary, deliveries, merge, callbacks };
}

test('the workflow merge waits for the current automated verdict across counts, notifications and approval', async t => {
  const { services, action, review, approve, summary, pull } = await proposed(t);
  await assert.rejects(services.actions.amend(action.id, { by, payload: { ...action.payload, commit: 'e'.repeat(40) } }), /fresh proposal/);
  assert.equal(await services.actions.readyForNotice(action), false);
  assert.equal((await services.actions.withReviewStatus([action]))[0]?.waitingForReview, true);
  assert.equal((await summary())?.queuedCount, 0);
  assert.equal((await summary())?.attention?.nextDecisionId, null);
  await assert.rejects(approve(), /automated review/);
  await review();
  assert.equal(await services.actions.readyForNotice(action), true);
  assert.equal((await summary())?.attention?.nextDecisionId, action.id);
  await services.pullRequests.syncHead(pull.id, 'b'.repeat(40));
  assert.equal(await services.actions.readyForNotice(action), false);
  await assert.rejects(approve(), /changed|current commit/);
});

test('a change request returns the exact merge to the workflow and only a newly reviewed commit becomes actionable', async t => {
  const { services, action, review, approve, summary, pull, deliveries, merge, callbacks } = await proposed(t);
  await review();
  await services.pullRequests.submitReview(pull.id, { by, verdict: 'comment', body: 'For information' });
  assert.equal((await summary())?.queuedCount, 1);
  const returned = await services.pullRequests.submitReview(pull.id, {
    by, verdict: 'changes_requested', headSha: change.commit, body: 'Cover empty dates',
  });
  assert.equal(returned.routedToWorkflow, true);
  await services.callbacks.runOnce();
  await services.callbacks.runOnce();
  assert.deepEqual(callbacks, [action.id]);
  const rejected = await services.actions.get(action.id);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.decision?.comment, 'Cover empty dates');
  assert.equal(rejected.decision?.by.id, by.id);
  assert.equal((await summary())?.queuedCount, 0);
  assert.equal((await summary())?.changesRequested, true);
  await assert.rejects(approve(), /rejected|changes requested/i);
  await assert.rejects(services.pullRequests.submitReview(pull.id, {
    by, verdict: 'approve', headSha: change.commit, body: 'Stale' }), /changes requested/i);
  const next = 'b'.repeat(40);
  await services.pullRequests.syncHead(pull.id, next);
  const revision = await merge(next);
  assert.equal((await summary())?.queuedCount, 0);
  await review(next);
  assert.equal((await summary())?.attention?.nextDecisionId, revision.id);
  assert.ok(!(await summary())?.changesRequested);
  assert.equal(deliveries.length, 1);
  assert.equal((await api.verify()).ok, true);
});

test('a worker rejection with revision instructions keeps the same commit from returning to the inbox', async t => {
  const { services, action, merge, summary } = await proposed(t, false);
  await services.actions.decide(action.id, { by, approve: false, revision: 1, comment: 'Add a test' });
  assert.equal((await summary())?.changesRequested, true);
  const duplicate = await merge();
  assert.equal(await services.actions.readyForNotice(duplicate), false);
  const response = await api.inject({ method: 'GET', url: '/api/actions?status=queued&readyOnly=true' }, 'approver');
  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.json(), []);
  const raw = await api.inject({ method: 'GET', url: '/api/actions?status=queued' }, 'approver');
  assert.equal(raw.json()[0].decisionHold.kind, 'changes_requested');
  await assert.rejects(services.actions.decide(duplicate.id, { by, approve: true, revision: 1 }), /changes requested/i);
});

test('a late change request stops an already authorized merge before the webhook can run', async t => {
  const { services, pull, deliveries, approve } = await proposed(t, false);
  await approve();
  await services.pullRequests.record(pull, [{ kind: 'review', externalId: 'review:17', author: 'maintainer',
    body: 'Needs tests', headSha: change.commit, verdict: 'changes_requested', url: null, occurredAt: new Date() }]);
  assert.equal((await services.execution.runOnce())?.status, 'failed');
  assert.equal(deliveries.length, 1);
});

test('a reviewer run that finishes without a verdict marks the hold stalled while still allowing rejection', async t => {
  const { services, caseId, action, approve } = await proposed(t, true);
  await api.registerAgent('reviewer');
  const run = await createRun(context.pool, {
    caseId, agentId: 'reviewer', task: 'Review PR', startedBy: { type: 'system', id: 'pipeline' },
    runtime: 'codex', model: 'test-model', workspace: null,
  });
  await finishRun(context.pool, run.id, {
    status: 'succeeded',
    result: 'Review blocked. Trimtab did not expose pr_review.',
    error: null,
  }, { type: 'system', id: 'runner' });

  const [pull] = await services.pullRequests.ofCase(caseId);
  assert.equal(pull?.reviewGate?.blocked, true);
  assert.equal(pull?.reviewGate?.stalled, true);
  assert.match(pull?.reviewGate?.reason ?? '', /ended without a verdict.*pr_review/);

  const [held] = await services.actions.withReviewStatus([action]);
  assert.equal(held?.decisionHold?.kind, 'review');
  assert.equal(held?.decisionHold?.stalled, true);
  assert.match(held?.decisionHold?.reason ?? '', /ended without a verdict/);

  await assert.rejects(approve(), /automated review/);
  const rejected = await services.actions.decide(action.id, { by, approve: false, revision: action.revision, comment: 'Needs manual fix' });
  assert.equal(rejected.status, 'rejected');
});

test('when Trimtab implementer is enabled, requesting changes cancels the workflow merge quietly and launches on the PR branch', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-option-a-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remoteRoot = join(dir, 'remotes');
  const bare = join(remoteRoot, change.repo + '.git');
  const seed = join(dir, 'seed');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=develop', bare]);
  execFileSync('git', ['clone', '--quiet', bare, seed]);
  git(seed, 'config', 'user.name', 'Test');
  git(seed, 'config', 'user.email', 'test@example.invalid');
  writeFileSync(join(seed, 'README.md'), 'base\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'Base commit');
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/develop');
  git(seed, 'checkout', '-q', '-b', change.branch);
  writeFileSync(join(seed, 'movement.cs'), 'speed = 10;\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'Initial movement');
  const headSha = git(seed, 'rev-parse', 'HEAD');
  git(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${change.branch}`);
  git(seed, 'push', '-q', 'origin', `${headSha}:refs/pull/7/head`);

  const callbackBodies: Record<string, unknown>[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    const message = JSON.parse(String(init.body));
    if (message.event === 'finished') {
      callbackBodies.push(message);
      return Response.json({});
    }
    return Response.json({
      pullRequest: { number: 7, repo: change.repo, head: change.branch, base: 'develop', draft: false, url: 'https://github.com/example/fitness/pull/7' },
      prNumber: 7,
      prUrl: 'https://github.com/example/fitness/pull/7',
    });
  });

  const launched: { workDir: string; branch: string; head: string; prompt: string; committedSha?: string }[] = [];
  const launcher = new ScriptedLauncher('codex');
  const workspace = new GitWorkspace({ token: 'fake-token', workspaceDir: join(dir, 'workspaces'), gitUrl: remoteRoot.replaceAll('\\', '/') });
  const implementerRole = testRole('implementer', { workspace: true, tools: ['Read', 'Edit', 'Write', 'Bash'], runtime: 'codex' });
  const revisionPolicy = parsePolicy(`
id: implementation-revision
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unrecognized action. }
rules:
  - { match: github.pr.publish, tier: T1, reason: Open the PR for review. }
  - { match: github.pr.merge, tier: T2, reason: Review the change before merging. }
  - { match: git.push, tier: T1, reason: Agents push to their own branches. }
  - { match: pr.review, tier: T1, reason: Automated code review. }
  - { match: pr.merge, tier: T2, reason: Merges require human approval. }
agents:
  implementer:
    may:
      - github.pr.publish: { repo: example/fitness, branch: "agent/*" }
      - github.pr.merge: { repo: example/fitness, branch: "agent/*" }
      - git.push: { branch: "agent/*" }
  reviewer:
    may: [pr.review]
  release:
    may: [pr.merge]
`);
  const services = createServices(context.pool, fixedPolicy(revisionPolicy), {
    catalog: options.catalog,
    callbacks: { sender: options.callbacks, pollMs: 60000, onError: error => assert.fail(String(error)) },
    pipeline: { pipeline, pollMs: 60000, onError: error => assert.fail(String(error)) },
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map([[implementerRole.id, implementerRole]]),
      workspace,
      repos: [change.repo],
      runsDir: join(dir, 'runs'),
    },
  });
  launcher.script = async spec => {
    const entry: { workDir: string; branch: string; head: string; prompt: string; committedSha?: string } = {
      workDir: spec.workDir,
      branch: git(spec.workDir, 'rev-parse', '--abbrev-ref', 'HEAD'),
      head: git(spec.workDir, 'rev-parse', 'HEAD'),
      prompt: spec.prompt,
    };
    writeFileSync(join(spec.workDir, 'movement.cs'), 'speed = 12.5;\n');
    assert.equal(services.runs.canCommitWorkspace(spec.runId), true);
    const committed = await services.runs.commitWorkspace(spec.runId, { message: 'Increase grapple speed by 25%' });
    entry.committedSha = committed.commit;
    await services.actions.propose({
      caseId,
      agentId: 'implementer',
      runId: spec.runId,
      type: 'git.push',
      target: { repo: change.repo, branch: change.branch },
      payload: { commit: committed.commit },
      reason: 'Push revised movement change.',
    });
    launched.push(entry);
    return { result: 'Revised the movement speed.' };
  };
  await services.callbacks.runOnce();
  await services.pipeline.runOnce();
  await api.registerAgent('implementer');

  const { case: { id: caseId } } = await services.cases.open({ ...ticket, openedBy: by });
  const target = { repo: change.repo, branch: change.branch, taskId: change.taskId };
  const proposal = { agentId: 'implementer', caseId, reason: 'Publish for review', target, payload: { commit: headSha, title: 'Movement', draft: false } };
  await services.actions.propose({ ...proposal, type: 'github.pr.publish' });
  await services.execution.drain();
  const [pull] = await services.pullRequests.ofCase(caseId);
  assert.ok(pull);
  assert.equal(pull.headSha, headSha);
  const mergeAction = await services.actions.propose({
    ...proposal,
    type: 'github.pr.merge',
    target: { ...target, pr: pull.number },
    callbackUrl: origin + '/resume/77',
  });

  // Submitting changes_requested routes directly to Trimtab instead of the workflow wait loop.
  const reviewed = await services.pullRequests.submitReview(pull.id, {
    by, verdict: 'changes_requested', headSha, body: 'Increase grapple speed by 25%',
  });
  assert.equal(reviewed.startedRevision, 'trimtab');
  assert.equal(reviewed.routedToWorkflow, undefined);

  // The queued workflow merge is cancelled with an empty comment so n8n exits without adding agent-revise.
  const cancelledMerge = await services.actions.get(mergeAction.id);
  assert.equal(cancelledMerge.status, 'rejected');
  assert.equal(cancelledMerge.decision?.comment, null);
  await services.callbacks.runOnce();
  assert.equal(callbackBodies.length, 1);
  assert.equal((callbackBodies[0]?.decision as { comment: string | null })?.comment, null);

  // Running the pipeline launches Trimtab's implementer directly on the PR's actual head branch.
  await services.pipeline.runOnce();
  await services.runs.settled();
  assert.equal(launched.length, 1);
  assert.equal(launched[0]?.branch, change.branch);
  assert.equal(launched[0]?.head, headSha);
  assert.match(launched[0]?.committedSha ?? '', /^[0-9a-f]{40}$/);
  assert.notEqual(launched[0]?.committedSha, headSha);
  assert.match(launched[0]?.prompt ?? '', new RegExp(`PR #7.*${change.branch}`));
  assert.match(launched[0]?.prompt ?? '', /git_commit/);
  const runs = await services.runs.ofCase(caseId);
  assert.equal(runs[0]?.status, 'succeeded');
});

test('a PR revision run that exits without proposing any action is marked failed, not succeeded', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-noop-rev-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const remoteRoot = join(dir, 'remotes');
  const bare = join(remoteRoot, change.repo + '.git');
  const seed = join(dir, 'seed');
  const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '--bare', '--quiet', '--initial-branch=develop', bare]);
  execFileSync('git', ['clone', '--quiet', bare, seed]);
  git(seed, 'config', 'user.name', 'Test');
  git(seed, 'config', 'user.email', 'test@example.invalid');
  writeFileSync(join(seed, 'README.md'), 'base\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'Base commit');
  git(seed, 'push', '-q', 'origin', 'HEAD:refs/heads/develop');
  git(seed, 'checkout', '-q', '-b', change.branch);
  writeFileSync(join(seed, 'movement.cs'), 'speed = 10;\n');
  git(seed, 'add', '.');
  git(seed, 'commit', '-q', '-m', 'Initial movement');
  const headSha = git(seed, 'rev-parse', 'HEAD');
  git(seed, 'push', '-q', 'origin', `HEAD:refs/heads/${change.branch}`);
  git(seed, 'push', '-q', 'origin', `${headSha}:refs/pull/7/head`);

  t.mock.method(globalThis, 'fetch', async () => Response.json({
    pullRequest: { number: 7, repo: change.repo, head: change.branch, base: 'develop', draft: false, url: 'https://github.com/example/fitness/pull/7' },
  }));

  const launcher = new ScriptedLauncher('codex');
  launcher.script = async spec => {
    // Reject path traversal and empty commits on the trusted host git_commit path.
    await assert.rejects(services.runs.commitWorkspace(spec.runId, { message: 'Empty' }), /Nothing to commit/);
    await assert.rejects(services.runs.commitWorkspace(spec.runId, { message: 'Bad', paths: ['../escape'] }), /not allowed/);
    await assert.rejects(services.runs.commitWorkspace(spec.runId, { message: 'Bad', paths: ['.git/config'] }), /not allowed/);
    return { result: 'The read-only workspace blocked repository access.' };
  };
  const workspace = new GitWorkspace({ token: 'fake-token', workspaceDir: join(dir, 'workspaces'), gitUrl: remoteRoot.replaceAll('\\', '/') });
  const implementerRole = testRole('implementer', { workspace: true, tools: ['Read', 'Edit', 'Write', 'Bash'], runtime: 'codex' });
  const services = createServices(context.pool, options.policy, {
    catalog: options.catalog,
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map([[implementerRole.id, implementerRole]]),
      workspace,
      repos: [change.repo],
      runsDir: join(dir, 'runs'),
    },
  });
  await api.registerAgent('implementer');
  const { case: { id: caseId } } = await services.cases.open({ ...ticket, openedBy: by });
  await services.actions.propose({
    agentId: 'implementer', caseId, type: 'github.pr.publish', reason: 'Publish',
    target: { repo: change.repo, branch: change.branch, taskId: change.taskId },
    payload: { commit: headSha, title: 'Movement', draft: false },
  });
  await services.execution.drain();

  const started = await services.runs.start({
    caseId, agentId: 'implementer', repo: change.repo, pr: 7, headSha, task: 'Revise PR #7', by,
  });
  await services.runs.settled();
  const ended = await services.runs.get(started.id);
  assert.equal(ended.status, 'failed');
  assert.match(ended.result ?? '', /read-only workspace/);
  assert.match(ended.error ?? '', /without pushing a commit or proposing any action/);

  // A PR revision run that only posts a blocker comment without pushing a commit also fails.
  launcher.script = async spec => {
    await services.actions.propose({
      caseId, agentId: 'implementer', runId: spec.runId, type: 'pr.comment',
      target: { repo: change.repo, pr: 7 }, payload: { body: 'Blocked: tests could not run.' },
      reason: 'Report blocker',
    });
    return { result: 'Posted blocker comment; no files changed.' };
  };
  const commentOnly = await services.runs.start({
    caseId, agentId: 'implementer', repo: change.repo, pr: 7, headSha, task: 'Revise PR #7 again', by,
  });
  await services.runs.settled();
  const endedCommentOnly = await services.runs.get(commentOnly.id);
  assert.equal(endedCommentOnly.status, 'failed');
  assert.match(endedCommentOnly.error ?? '', /without pushing a new commit.*pr\.comment/);
});

test('missing pr.review grant stalls the review gate and skips pipeline reviewer triggers without burning spend', async t => {
  const { deliveries } = interceptDelivery(t);
  const launcher = new ScriptedLauncher('codex');
  const reviewerRole = testRole('reviewer', { workspace: true, tools: ['Read'], runtime: 'codex' });
  const services = createServices(context.pool, options.policy, {
    catalog: options.catalog,
    pipeline: { pipeline, pollMs: 60000, onError: error => assert.fail(String(error)) },
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map([[reviewerRole.id, reviewerRole]]),
    },
  });
  await services.pipeline.runOnce();
  await api.registerAgent('implementer');
  await api.registerAgent('reviewer');
  const { case: { id: caseId } } = await services.cases.open({ ...ticket, openedBy: by });
  await services.actions.propose({
    agentId: 'implementer', caseId, type: 'github.pr.publish', reason: 'Publish',
    target: { repo: change.repo, branch: change.branch, taskId: change.taskId },
    payload: { commit: change.commit, title: 'Movement', draft: false },
  });
  await services.execution.drain();
  assert.equal(deliveries.length, 1);

  await services.pipeline.runOnce();
  await services.runs.settled();
  assert.equal(launcher.launches.length, 0, 'reviewer must not launch when policy lacks pr.review');

  const [pull] = await services.pullRequests.ofCase(caseId);
  assert.equal(pull?.reviewGate?.blocked, true);
  assert.equal(pull?.reviewGate?.stalled, true);
  assert.match(pull?.reviewGate?.reason ?? '', /does not grant pr\.review/);
});

test('approvers can queue a governed pr.merge for an open reviewed PR without bypassing approval or review gates', async t => {
  interceptDelivery(t);
  const mergePolicy = parsePolicy(`
id: manual-merge-queue
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unrecognized action. }
rules:
  - { match: github.pr.publish, tier: T1, reason: Open the PR for review. }
  - { match: pr.review, tier: T1, reason: Automated code review. }
  - { match: pr.merge, tier: T2, reason: Merges require human approval. }
agents:
  implementer:
    may:
      - github.pr.publish: { repo: example/fitness, branch: "agent/*" }
  reviewer:
    may: [pr.review]
  release:
    may: [pr.merge]
`);
  const services = createServices(context.pool, fixedPolicy(mergePolicy), {
    catalog: options.catalog,
    pipeline: { pipeline, pollMs: 60000, onError: error => assert.fail(String(error)) },
  });
  await services.pipeline.runOnce();
  await api.registerAgent('implementer');
  await api.registerAgent('release');
  const { case: { id: caseId } } = await services.cases.open({ ...ticket, openedBy: by });
  const publish = await services.actions.propose({
    agentId: 'implementer', caseId, type: 'github.pr.publish', reason: 'Publish',
    target: { repo: change.repo, branch: change.branch, taskId: change.taskId },
    payload: { commit: change.commit, title: 'Movement', draft: false },
  });
  await services.execution.drain();
  const [pull] = await services.pullRequests.ofCase(caseId);
  assert.ok(pull);

  // Blocked while automated review is still pending.
  await assert.rejects(services.pullRequests.proposeMerge(pull.id, { by }), /automated review/i);

  // Once reviewed & approved, approver can queue a governed T2 pr.merge proposal.
  await recordAutomatedPullRequestReview(context.pool, {
    repo: change.repo, number: pull.number, verdict: 'approved', headSha: change.commit,
    summary: 'Looks good', body: 'Looks good', externalId: 'review:ok', actionId: publish.id, agentId: 'reviewer', url: null,
  }, { type: 'system', id: 'executor' });

  const queued = await services.pullRequests.proposeMerge(pull.id, { by, method: 'squash' });
  assert.equal(queued.type, 'pr.merge');
  assert.equal(queued.status, 'queued');
  assert.equal(queued.agentId, 'release');
  assert.deepEqual(queued.target, { repo: change.repo, pr: pull.number, base: 'develop', headSha: change.commit });
  assert.deepEqual(queued.payload, { method: 'squash' });

  // Duplicate merge proposal for the same commit is refused.
  await assert.rejects(services.pullRequests.proposeMerge(pull.id, { by }), /already open or completed/);
  assert.equal((await api.verify()).ok, true);
});

test('an unconfirmed workflow callback surfaces on the case until a new implementer run starts', async t => {
  const { services, caseId, action } = await proposed(t, false);
  // Make the resume callback fail so CallbackService records callback.unconfirmed.
  t.mock.method(globalThis, 'fetch', async () => new Response('expired wait', { status: 404 }));
  const errors: unknown[] = [];
  const failingCallbacks = createServices(context.pool, options.policy, {
    catalog: options.catalog,
    callbacks: { sender: options.callbacks, pollMs: 60000, onError: error => errors.push(error) },
  });
  await services.actions.decide(action.id, { by, approve: false, revision: action.revision, comment: 'Revise please' });
  await failingCallbacks.callbacks.runOnce();
  assert.equal(errors.length, 1);

  const detail = await services.cases.get(caseId);
  assert.equal(detail.unconfirmedCallback?.actionId, action.id);
  assert.equal(detail.unconfirmedCallback?.actionType, 'github.pr.merge');
  const listed = (await services.cases.list()).find(item => item.id === caseId);
  assert.equal(listed?.unconfirmedCallback?.actionId, action.id);

  // Starting a Trimtab run clears the stale handoff alert immediately.
  await createRun(context.pool, {
    caseId, agentId: 'implementer', task: 'Take over revision', startedBy: by,
    runtime: 'codex', model: 'test-model', workspace: null,
  });
  assert.equal((await services.cases.get(caseId)).unconfirmedCallback, undefined);
  assert.equal((await services.cases.list()).find(item => item.id === caseId)?.unconfirmedCallback, undefined);
});

test('a human approver can override automated reviewer changes_requested without bypassing human change requests', async t => {
  interceptDelivery(t);
  const overridePolicy = parsePolicy(`
id: override-test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unrecognized action. }
rules:
  - { match: github.pr.publish, tier: T1, reason: Branch }
  - { match: pr.review, tier: T1, reason: Review }
  - { match: pr.merge, tier: T2, reason: Merge }
agents:
  implementer:
    may:
      - github.pr.publish: { repo: example/fitness, branch: "agent/*" }
  reviewer: { may: [pr.review] }
  release: { may: [pr.merge] }
`);
  const services = createServices(context.pool, fixedPolicy(overridePolicy), {
    catalog: options.catalog,
    pipeline: { pipeline, pollMs: 60000, onError: error => assert.fail(String(error)) },
  });
  await services.pipeline.runOnce();
  await api.registerAgent('implementer');
  await api.registerAgent('reviewer');
  await api.registerAgent('release');
  const { case: { id: caseId } } = await services.cases.open({ ...ticket, openedBy: by });
  const publish = await services.actions.propose({
    agentId: 'implementer', caseId, type: 'github.pr.publish', reason: 'Publish',
    target: { repo: change.repo, branch: change.branch, taskId: change.taskId },
    payload: { commit: change.commit, title: 'Movement', draft: false },
  });
  await services.execution.drain();
  const [pull] = await services.pullRequests.ofCase(caseId);
  assert.ok(pull);

  // Automated reviewer flags findings on the commit.
  await recordAutomatedPullRequestReview(context.pool, {
    repo: change.repo, number: pull.number, verdict: 'changes_requested', headSha: change.commit,
    summary: 'Unity batch tests could not run in sandbox.', body: 'Run Unity tests locally.',
    externalId: 'review:auto-cr', actionId: publish.id, agentId: 'reviewer', url: null,
  }, { type: 'system', id: 'executor' });

  const [flagged] = await services.pullRequests.ofCase(caseId);
  assert.equal(flagged?.reviewStatus, 'changes_requested');
  assert.equal(flagged?.reviewGate?.blocked, true);
  assert.equal(flagged?.reviewGate?.overridable, true);
  await assert.rejects(services.pullRequests.proposeMerge(pull.id, { by }), /Automated review requested changes/i);

  // Human explicitly approves the exact commit to override automated findings.
  const approved = await services.pullRequests.submitReview(pull.id, {
    by, verdict: 'approve', headSha: change.commit, body: 'Verified Unity tests locally.',
  });
  assert.equal(approved.verdict, 'approved');
  assert.equal(approved.headSha, change.commit);

  const [unblocked] = await services.pullRequests.ofCase(caseId);
  assert.equal(unblocked?.reviewStatus, 'approved');
  assert.equal(unblocked?.reviewGate?.blocked, false);
  assert.equal(unblocked?.reviewGate?.overridable, undefined);

  // Now merge queueing succeeds and remains human-gated (queued).
  const queued = await services.pullRequests.proposeMerge(pull.id, { by });
  assert.equal(queued.type, 'pr.merge');
  assert.equal(queued.status, 'queued');

  // If a human later requests changes on the same commit, it is NOT overridable.
  await services.pullRequests.submitReview(pull.id, {
    by, verdict: 'changes_requested', headSha: change.commit, body: 'Human found a bug.',
  });
  const [humanBlocked] = await services.pullRequests.ofCase(caseId);
  assert.equal(humanBlocked?.reviewGate?.blocked, true);
  assert.equal(humanBlocked?.reviewGate?.overridable, undefined);
  await assert.rejects(
    services.pullRequests.submitReview(pull.id, { by, verdict: 'approve', headSha: change.commit, body: 'Try anyway' }),
    /Changes requested/i,
  );
  assert.equal((await api.verify()).ok, true);
});
