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
  await services.actions.decide(action.id, { approve: false, by: { type: 'human', id: 'approver' }, comment: 'Too formal.' });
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
