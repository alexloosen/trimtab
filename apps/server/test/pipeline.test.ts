import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';
import type { AuditEntry, CasePipeline, CaseSummary } from '@trimtab/core';
import type { IncomingMessage } from '@trimtab/db';
import { parsePipeline, type Pipeline } from '@trimtab/pipeline';
import { createServices, DEFAULT_RUNNER_OPTIONS, pipelineEventOf, type Services } from '../src/services/index.ts';
import { apiClient, useTestApp, fixedPolicy } from './helpers.ts';
import { gate, ScriptedLauncher, testRole } from './scripted-launcher.ts';

const context = useTestApp();
const api = apiClient(context);
const SHIPPED_SOURCE = readFileSync(new URL('../../../pipelines/customer-request.yaml', import.meta.url), 'utf8');
const SHIPPED = parsePipeline(SHIPPED_SOURCE);
const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-pipeline-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));

let launcher: ScriptedLauncher;
let services: Services;

function engine(pipeline: Pipeline = SHIPPED): Services {
  return createServices(context.pool, fixedPolicy(context.policy), {
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map(['intake', 'clarifier', 'planner'].map((id) => [id, testRole(id)])),
      runsDir,
      onError: (error) => assert.fail(String(error)),
    },
    pipeline: { pipeline, pollMs: 60_000, onError: (error) => assert.fail(String(error)) },
  });
}

beforeEach(async () => {
  launcher = new ScriptedLauncher();
  for (const id of ['intake', 'clarifier', 'planner']) await api.registerAgent(id);
  services = engine();
  // The pipeline starts at the end of the log.
  await services.pipeline.runOnce();
});

function mail(inReplyTo: string | null = null): IncomingMessage {
  return {
    messageId: `${randomUUID()}@customer.example`,
    inReplyTo,
    references: inReplyTo ? [inReplyTo] : [],
    from: { address: 'maria@customer.example', name: 'Maria' },
    to: ['support@trimtab.test'],
    subject: inReplyTo ? 'Re: Export my workouts?' : 'Export my workouts?',
    text: 'Can I export my workouts?',
    sentAt: new Date(),
  };
}

const releases: (() => void)[] = [];

/** Keeps intake runs going until the test opens the returned gate; afterEach opens it too, so a failing test can't hang. */
function holdIntake(): { open: () => void } {
  const hold = gate();
  releases.push(hold.open);
  launcher.script = async (spec) => {
    if (spec.role.id === 'intake') await hold.opened;
    return { result: 'Done.' };
  };
  return hold;
}

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await services.runs.settled();
});

/** One pass of the engine, then waits for the runs it started. */
async function step(): Promise<void> {
  await services.pipeline.runOnce();
  await services.runs.settled();
}

async function newMailCase(): Promise<{ caseId: string; messageId: string }> {
  const first = mail();
  const received = await services.messages.receive(first);
  assert.ok(received);
  return { caseId: received.case.id, messageId: first.messageId };
}

test('a new customer mail starts intake, and the ticket intake creates starts the clarifier', async () => {
  launcher.script = async (spec) => {
    if (spec.role.id !== 'intake') return { result: 'Asked.' };
    const run = await services.runs.get(spec.runId);
    const proposed = await context.app.inject({
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${spec.token}` },
      payload: api.actionBody(run.caseId, { type: 'ticket.create' }),
    });
    assert.equal(proposed.json().status, 'approved', proposed.body);
    return { result: 'Ticket created.' };
  };
  const { caseId } = await newMailCase();
  await step();
  await services.execution.drain(); // the ticket is created
  await step();

  const runs = await services.runs.ofCase(caseId);
  assert.deepEqual(
    runs.map((run) => [run.agentId, run.status, run.trigger?.rule, `${run.startedBy.type}:${run.startedBy.id}`]),
    [
      ['clarifier', 'succeeded', 'clarify-new-ticket', 'system:pipeline'],
      ['intake', 'succeeded', 'intake-new-mail', 'system:pipeline'],
    ],
  );
  assert.equal(runs[0]?.trigger?.pipelineVersion, SHIPPED.version);
  assert.equal(launcher.launches[1]?.prompt.includes(SHIPPED.rules.find((r) => r.name === 'clarify-new-ticket')?.task ?? '?'), true);

  const state = (await api.inject({ method: 'GET', url: `/api/cases/${caseId}/pipeline` }, 'auditor')).json<CasePipeline>();
  assert.equal(state.stage, 'Clarifying');
  assert.deepEqual(
    state.triggers.map((t) => [t.rule, t.event, t.status]),
    [
      ['clarify-new-ticket', 'action.executed', 'started'],
      ['intake-new-mail', 'message.received', 'started'],
    ],
  );
  const listed = (await api.inject({ method: 'GET', url: '/api/cases' }, 'auditor')).json<CaseSummary[]>().find((c) => c.id === caseId);
  assert.deepEqual([listed?.stage, listed?.pipelinePaused], ['Clarifying', false]);
  const requested = (await api.auditEntries()).filter((e) => e.eventType === 'agent.run_requested').map((e) => e.payload.trigger);
  assert.deepEqual(requested, [
    { pipelineVersion: SHIPPED.version, rule: 'intake-new-mail' },
    { pipelineVersion: SHIPPED.version, rule: 'clarify-new-ticket' },
  ]);
});

test("customer replies during a run wait for it, and the same rule doesn't wait twice", async () => {
  const hold = holdIntake();
  const { caseId, messageId } = await newMailCase();
  await services.pipeline.runOnce(); // intake starts and is held
  await services.messages.receive(mail(messageId));
  await services.messages.receive(mail(messageId));
  await services.pipeline.runOnce();

  let state = await services.pipeline.ofCase(caseId);
  assert.deepEqual(
    state.triggers.map((t) => [t.rule, t.status, t.reason]),
    [
      ['clarify-customer-reply', 'skipped', 'The same rule is already waiting to start a run on this case'],
      ['clarify-customer-reply', 'pending', null],
      ['intake-new-mail', 'started', null],
    ],
  );
  hold.open();
  await services.runs.settled();
  await step();
  state = await services.pipeline.ofCase(caseId);
  assert.equal(state.triggers[1]?.status, 'started');
  assert.equal(state.stage, 'Clarifying');
});

test('pausing a case drops what waits and starts nothing until it is resumed', async () => {
  const hold = holdIntake();
  const { caseId, messageId } = await newMailCase();
  await services.pipeline.runOnce();
  await services.messages.receive(mail(messageId));
  await services.pipeline.runOnce();

  assert.equal((await api.inject({ method: 'POST', url: `/api/cases/${caseId}/pipeline/pause` }, 'auditor')).statusCode, 403);
  const paused = await api.inject({ method: 'POST', url: `/api/cases/${caseId}/pipeline/pause` }, 'approver');
  assert.deepEqual(paused.json<CasePipeline>().paused?.by, { type: 'human', id: 'approver' });
  hold.open();
  await services.runs.settled();
  await services.messages.receive(mail(messageId));
  await step();
  let state = await services.pipeline.ofCase(caseId);
  assert.deepEqual(
    state.triggers.map((t) => [t.status, t.reason]),
    [
      ['skipped', "The case's pipeline is paused"],
      ['skipped', "The case's pipeline is paused"],
      ['started', null],
    ],
  );

  await api.inject({ method: 'POST', url: `/api/cases/${caseId}/pipeline/resume` }, 'approver');
  await services.messages.receive(mail(messageId));
  await step();
  state = await services.pipeline.ofCase(caseId);
  assert.equal(state.paused, null);
  assert.equal(state.triggers[0]?.status, 'started', 'events after resuming start runs again');
  assert.equal((await services.runs.ofCase(caseId)).length, 2);
  const audit = (await api.auditEntries()).map((e) => e.eventType);
  assert.ok(audit.includes('pipeline.paused') && audit.includes('pipeline.resumed') && audit.includes('pipeline.trigger_skipped'));
});

test("a case stops at the pipeline's run limit: a person takes over", async () => {
  services = engine(
    parsePipeline(`
id: looping
maxRunsPerCase: 2
rules:
  - { name: every-mail, stage: Clarifying, on: message.received, run: clarifier, task: Answer. }
`),
  );
  await services.pipeline.runOnce();
  const { caseId, messageId } = await newMailCase();
  await step();
  await services.messages.receive(mail(messageId));
  await step();
  await services.messages.receive(mail(messageId));
  await step();
  assert.equal((await services.runs.ofCase(caseId)).length, 2);
  const [latest] = (await services.pipeline.ofCase(caseId)).triggers;
  assert.deepEqual([latest?.status, latest?.reason], ['skipped', "The case has had 2 agent runs, the pipeline's limit; a person takes over"]);
});

test('a rejected mail sends the clarifier back; what happened before the pipeline started is not replayed', async () => {
  const before = await newMailCase();
  const fresh = engine(parsePipeline(SHIPPED_SOURCE.replace('id: customer-request', 'id: fresh')));
  await fresh.pipeline.runOnce();
  assert.deepEqual((await fresh.pipeline.ofCase(before.caseId)).triggers, [], 'a new pipeline starts at the end of the log');

  const caseId = (await api.openCase()).id;
  const action = await services.actions.propose({ ...api.actionBody(caseId), agentId: 'clarifier' } as never);
  await services.actions.decide(action.id, { revision: action.revision, approve: false, by: { type: 'human', id: 'approver' }, comment: 'Too formal.' });
  await step();
  const [rerun] = await services.runs.ofCase(caseId);
  assert.deepEqual([rerun?.agentId, rerun?.trigger?.rule], ['clarifier', 'clarify-again-after-rejection']);
});

test('pull request reviews become events with their verdict; policy refusals count as rejections', async () => {
  const entry = (eventType: string, payload: AuditEntry['payload']): AuditEntry =>
    ({ seq: 7, caseId: randomUUID(), eventType, payload, subject: { type: 'pull_request', id: randomUUID() } }) as AuditEntry;
  assert.deepEqual(
    (await pipelineEventOf(context.pool, entry('pull_request.review', { repo: 'acme/app', author: 'jane', verdict: 'changes_requested' })))
      ?.attributes,
    { repo: 'acme/app', author: 'jane', verdict: 'changes_requested' },
  );
  assert.equal((await pipelineEventOf(context.pool, entry('pull_request.merged', { repo: 'acme/app' })))?.name, 'pr.merged');
  assert.equal(await pipelineEventOf(context.pool, entry('pipeline.paused', {})), null);

  const caseId = (await api.openCase()).id;
  const denied = await services.actions.propose({ ...api.actionBody(caseId, { type: 'payment.card.charge' }), agentId: 'clarifier' } as never);
  assert.equal(denied.status, 'rejected');
  const evaluated = (await api.auditEntries()).find((e) => e.eventType === 'action.evaluated' && e.subject.id === denied.id);
  assert.ok(evaluated);
  assert.deepEqual((await pipelineEventOf(context.pool, evaluated))?.attributes, { type: 'payment.card.charge', agent: 'clarifier' });

  // An agent's comment, once the watcher saw it on GitHub, names the agent through its action.
  const comment = await services.actions.propose({ ...api.actionBody(caseId, { type: 'ticket.comment' }), agentId: 'planner' } as never);
  assert.deepEqual(
    (await pipelineEventOf(context.pool, entry('pull_request.comment', { repo: 'acme/app', author: 'bot', fromTrimtab: true, actionId: comment.id })))
      ?.attributes,
    { repo: 'acme/app', author: 'bot', fromTrimtab: true, agent: 'planner' },
  );
  assert.equal((await pipelineEventOf(context.pool, entry('pull_request.comment', { repo: 'acme/app', author: 'jane' })))?.attributes.agent, '');
});

test('review-before-human gate blocks PR approval and pr.merge until reviewer finishes, then pipeline deterministically queues pr.merge', async () => {
  for (const id of ['implementer', 'reviewer', 'release']) await api.registerAgent(id);
  const sentNotices: string[] = [];
  const fakeMailer = {
    from: { address: 'trimtab@trimtab.test', name: 'Trimtab' },
    send: async (msg: { subject: string }) => {
      sentNotices.push(msg.subject);
    },
  };
  await context.pool.query("UPDATE users SET email = 'approver@trimtab.test', notify_by_email = true WHERE id = 'approver'");

  const gated = createServices(context.pool, fixedPolicy(context.policy), {
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map(['intake', 'clarifier', 'planner', 'implementer', 'reviewer', 'release'].map((id) => [id, testRole(id)])),
      runsDir,
      onError: (error) => assert.fail(String(error)),
    },
    pipeline: { pipeline: SHIPPED, pollMs: 60_000, onError: (error) => assert.fail(String(error)) },
    notifications: { mailer: fakeMailer as never, publicUrl: 'http://127.0.0.1:4100', codeTtlHours: 72, onError: (error) => assert.fail(String(error)) },
  });
  await gated.pipeline.runOnce();

  const caseId = (await api.openCase()).id;
  // Simulate pr.open tracking a PR directly in DB with headSha, while automated review pipeline is active.
  const openAction = await gated.actions.propose({
    caseId,
    agentId: 'implementer',
    type: 'pr.open',
    target: { repo: 'acme/app', base: 'main', head: 'agent/gated' },
    payload: { title: 'Gated PR' },
    reason: 'Opened PR.',
  });
  await gated.execution.drain();
  const { trackPullRequest, recordAutomatedPullRequestReview, syncPullRequestHead } = await import('@trimtab/db');
  const headSha = 'c'.repeat(40);
  await trackPullRequest(
    context.pool,
    caseId,
    openAction.id,
    { repo: 'acme/app', number: 42, url: 'https://github.com/acme/app/pull/42', head: 'agent/gated', base: 'main', headSha },
    { type: 'system', id: 'executor' },
  );

  // Before automated review finishes: gate is blocked, human approve & pr.merge approval are refused, and pr.merge notice is held.
  const [beforeReview] = await gated.pullRequests.ofCase(caseId);
  assert.equal(beforeReview?.reviewGate?.required, true);
  assert.equal(beforeReview?.reviewGate?.blocked, true);

  await assert.rejects(
    gated.pullRequests.submitReview(beforeReview!.id, { verdict: 'approve', body: 'LGTM', by: { type: 'human', id: 'approver' } }),
    /Waiting for automated review/,
  );

  // Requesting changes is still allowed even while waiting.
  const manualMerge = await gated.actions.propose({
    caseId,
    agentId: 'release',
    type: 'pr.merge',
    target: { repo: 'acme/app', pr: 42, base: 'main', headSha },
    payload: {},
    reason: 'Early merge proposal.',
  });
  assert.equal(manualMerge.status, 'queued');
  await gated.approvals.settled();
  assert.equal(sentNotices.length, 0, 'human notification is held while automated review is pending');

  await assert.rejects(
    gated.actions.decide(manualMerge.id, { revision: manualMerge.revision, approve: true, by: { type: 'human', id: 'approver' } }),
    /Waiting for automated review/,
  );
  // Reject the early merge so we can test deterministic queuing after review.
  await gated.actions.decide(manualMerge.id, { revision: manualMerge.revision, approve: false, by: { type: 'human', id: 'approver' }, comment: 'Wait for reviewer.' });

  // A second PR opens later on the same case. Reviewing the first must never select the newest.
  const second = await gated.actions.propose({
    caseId, agentId: 'implementer', type: 'pr.open',
    target: { repo: 'acme/app', base: 'main', head: 'agent/other' }, payload: { title: 'Other' }, reason: 'Second PR',
  });
  await gated.execution.drain();
  await trackPullRequest(context.pool, caseId, second.id, {
    repo: 'acme/app', number: 43, url: 'https://github.com/acme/app/pull/43', head: 'agent/other', base: 'main', headSha: 'b'.repeat(40),
  }, { type: 'system', id: 'executor' });

  // Queued reviewers must retain the exact event revision even if another PR moves meanwhile.
  const other = (await gated.pullRequests.ofCase(caseId)).find(pull => pull.number === 43);
  assert.ok(other);
  await syncPullRequestHead(context.pool, other.id, 'd'.repeat(40), { type: 'system', id: 'executor' });
  // Drain the three queued reviewer triggers (at most one active run per case at a time).
  for (let pass = 0; pass < 3; pass++) {
    await gated.pipeline.runOnce();
    await gated.runs.settled();
  }
  const reviews = (await gated.pipeline.ofCase(caseId)).triggers.filter(t => t.agentId === 'reviewer');
  reviews.sort((left, right) => left.eventSeq - right.eventSeq);
  assert.deepEqual(reviews.map(t => [t.event, t.reviewedPull]), [
    ['pr.opened', { repo: 'acme/app', pr: 42, base: 'main', headSha }],
    ['pr.opened', { repo: 'acme/app', pr: 43, base: 'main', headSha: 'b'.repeat(40) }],
    ['pr.updated', { repo: 'acme/app', pr: 43, base: 'main', headSha: 'd'.repeat(40) }],
  ]);
  const launchesBefore = launcher.launches.length;

  await recordAutomatedPullRequestReview(
    context.pool,
    {
      repo: 'acme/app',
      number: 42,
      verdict: 'approved',
      headSha,
      summary: 'Looks solid.',
      body: '**Automated review — Approved**\n\nLooks solid.',
      url: 'https://github.com/acme/app/pull/42#issuecomment-1',
      externalId: 'comment:1',
      actionId: openAction.id,
      agentId: 'reviewer',
    },
    { type: 'system', id: 'executor' },
  );

  // Pipeline deterministically queues pr.merge without launching a release LLM run!
  await gated.pipeline.runOnce();
  await gated.runs.settled();
  assert.equal(launcher.launches.length, launchesBefore, 'no redundant release LLM run was started');

  const queuedMerges = (await gated.actions.list({ caseId, status: 'queued' })).filter((a) => a.type === 'pr.merge');
  assert.equal(queuedMerges.length, 1);
  assert.deepEqual(queuedMerges[0]?.target, { repo: 'acme/app', pr: 42, base: 'main', headSha });
  assert.equal(queuedMerges[0]?.agentId, 'release');
  assert.match(queuedMerges[0]?.reason ?? '', /Looks solid\./);

  await recordAutomatedPullRequestReview(context.pool, {
    repo: 'acme/app', number: 42, verdict: 'approved', headSha, summary: 'Same commit.',
    body: 'Still approved', url: null, externalId: 'comment:2', actionId: openAction.id, agentId: 'reviewer',
  }, { type: 'system', id: 'executor' });
  await gated.pipeline.runOnce();
  const afterReplay = await gated.actions.list({ caseId, status: 'queued' });
  assert.equal(afterReplay.filter(action => action.type === 'pr.merge').length, 1);

  // Now the review gate is clear and human can approve pr.merge.
  const [afterReview] = await gated.pullRequests.ofCase(caseId);
  assert.equal(afterReview?.reviewGate?.blocked, false);
  const approved = await gated.actions.decide(queuedMerges[0]!.id, { revision: queuedMerges[0]!.revision, approve: true, by: { type: 'human', id: 'approver' } });
  assert.equal(approved.status, 'approved');
});

test('previewing a plan review exposes missing roles without starting work or changing history', async () => {
  const rule = SHIPPED.rules.find(candidate => candidate.name === 'review-proposed-plan');
  assert.ok(rule);
  services = engine({ ...SHIPPED, rules: [
    ...SHIPPED.rules,
    { ...rule, name: 'review-with-planner', run: 'planner' },
  ] });
  const by = { type: 'human', id: 'admin' } as const;
  await services.contextPacks.publish({ name: 'guidelines', content: 'First version', by });
  const active = await services.contextPacks.publish({ name: 'guidelines', content: 'Current version', by });
  await services.contextPacks.publish({ name: 'private', repo: 'other/app', content: 'Other project', by });
  const before = await api.auditEntries();
  const catalog = await api.inject({ method: 'GET', url: '/api/pipeline/catalog' }, 'auditor');
  assert.equal(catalog.statusCode, 200);
  assert.deepEqual(catalog.json()['action.queued'], { type: 'string', agent: 'string', tier: 'string' });
  assert.equal(catalog.json()['action.approved'], undefined);
  assert.ok(catalog.json()['plan.reviewed']);
  const result = await services.pipeline.preview('action.queued', { type: 'plan.propose' });
  assert.deepEqual(result.map(match => [match.rule, match.disabled]), [
    ['review-proposed-plan', true], ['review-with-planner', false],
  ]);
  assert.deepEqual(result[1]?.context, [{ name: 'guidelines', version: 2, sha256: active.sha256 }]);
  assert.deepEqual(await services.pipeline.preview('action.queued', { type: 'other' }), []);
  await assert.rejects(services.pipeline.preview('action.queued', { missing: 'value' }), /condition/);
  assert.equal(launcher.launches.length, 0);
  assert.deepEqual(await api.auditEntries(), before);
});
