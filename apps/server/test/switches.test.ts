import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, beforeEach, test } from 'node:test';
import type { Actor, Switches } from '@trimtab/core';
import type { IncomingMessage } from '@trimtab/db';
import { parsePipeline } from '@trimtab/pipeline';
import { createServices, DEFAULT_RUNNER_OPTIONS, type Services } from '../src/services/index.ts';
import { apiClient, TEST_SETUP, useTestApp, fixedPolicy } from './helpers.ts';
import { gate, ScriptedLauncher, testRole, untilStopped } from './scripted-launcher.ts';

const context = useTestApp();
const api = apiClient(context);
const PIPELINE = parsePipeline(readFileSync(new URL('../../../pipelines/customer-request.yaml', import.meta.url), 'utf8'));
const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-switches-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));
const ADMIN: Actor = { type: 'human', id: 'admin' };

let launcher: ScriptedLauncher;
let services: Services;
let caseId: string;
const releases: (() => void)[] = [];

/** Runs of the scripted agent last until their run is stopped, or the test lets them go. */
function holdRuns(): void {
  const hold = gate();
  releases.push(hold.open);
  launcher.script = async (spec) => {
    await Promise.race([hold.opened, untilStopped(spec.signal)]);
    return { ok: !spec.signal.aborted, result: 'Done.' };
  };
}

beforeEach(async () => {
  launcher = new ScriptedLauncher();
  for (const id of ['intake', 'clarifier']) await api.registerAgent(id);
  services = createServices(context.pool, fixedPolicy(context.policy), {
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map(['intake', 'clarifier'].map((id) => [id, testRole(id)])),
      runsDir,
      onError: (error) => assert.fail(String(error)),
    },
    pipeline: { pipeline: PIPELINE, pollMs: 60_000, onError: (error) => assert.fail(String(error)) },
  });
  await services.pipeline.runOnce();
  caseId = (await api.openCase()).id;
});

afterEach(async () => {
  for (const release of releases.splice(0)) release();
  await services.runs.settled();
});

const propose = (type = 'ticket.create', agentId = 'clarifier') =>
  services.actions.propose({ ...api.actionBody(caseId, { type }), agentId } as never);

function customerMail(): IncomingMessage {
  return {
    messageId: `${randomUUID()}@customer.example`,
    inReplyTo: null,
    references: [],
    from: { address: 'maria@customer.example', name: 'Maria' },
    to: ['support@trimtab.test'],
    subject: 'Export my workouts?',
    text: 'Can I export my workouts?',
    sentAt: new Date(),
  };
}

test('pausing an agent stops its runs and holds its approved actions until it is resumed', async () => {
  holdRuns();
  const run = await services.runs.start({ caseId, agentId: 'clarifier', task: 'Work.', by: TEST_SETUP });
  const approved = await propose();
  assert.equal(approved.status, 'approved', 'the policy lets ticket.create through on its own');

  const paused = await services.switches.pauseAgent('clarifier', 'Proposes tickets in a loop.', ADMIN);
  assert.equal(paused.pausedReason, 'Proposes tickets in a loop.');
  await services.runs.settled();
  const stopped = await services.runs.get(run.id);
  assert.deepEqual([stopped.status, stopped.error], ['cancelled', 'Agent clarifier was paused by admin: Proposes tickets in a loop.']);
  assert.equal(await services.execution.drain(), 0, "a paused agent's approved action waits");
  assert.equal((await services.actions.get(approved.id)).status, 'approved');

  await services.switches.resumeAgent('clarifier', ADMIN);
  assert.equal(await services.execution.drain(), 1);
  assert.equal((await services.actions.get(approved.id)).status, 'executed');
  assert.equal((await services.agents.get('clarifier')).pausedReason, null);
});

test('a halt stops every run, executes nothing, starts nothing, and queues what the policy would allow', async () => {
  holdRuns();
  const run = await services.runs.start({ caseId, agentId: 'clarifier', task: 'Work.', by: TEST_SETUP });
  const approvedBefore = await propose();

  const state = await services.switches.halt('Something is wrong with the mail connector.', ADMIN);
  assert.deepEqual(state.halt?.by, ADMIN);
  await services.runs.settled();
  assert.equal((await services.runs.get(run.id)).status, 'cancelled');
  assert.equal(await services.execution.drain(), 0, 'nothing executes while halted');

  const held = await propose();
  assert.equal(held.status, 'queued', 'what the policy would allow waits for a person');
  assert.match(held.riskReason ?? '', /^Trimtab is halted \(Something is wrong with the mail connector\.\); /);
  const evaluated = (await api.auditEntries()).find((e) => e.eventType === 'action.evaluated' && e.subject.id === held.id);
  assert.deepEqual([evaluated?.payload.decision, evaluated?.payload.limitedBy], ['queue', 'halt']);
  await assert.rejects(
    services.runs.start({ caseId: (await api.openCase('Another')).id, agentId: 'clarifier', task: 'Work.', by: TEST_SETUP }),
    /Trimtab is halted \(Something is wrong with the mail connector\.\): no agent runs start/,
  );

  // A customer mail during the halt fires the pipeline's rule, which is recorded as skipped.
  const received = await services.messages.receive(customerMail());
  await services.pipeline.runOnce();
  const [trigger] = (await services.pipeline.ofCase(received!.case.id)).triggers;
  assert.deepEqual([trigger?.status, trigger?.reason], ['skipped', 'Trimtab is halted']);

  await services.switches.resume(ADMIN);
  assert.equal(await services.execution.drain(), 1, 'what was approved before the halt runs now');
  assert.equal((await services.actions.get(approvedBefore.id)).status, 'executed');
  await services.pipeline.runOnce();
  assert.equal((await services.runs.ofCase(received!.case.id)).length, 0, 'nothing is replayed');
});

test('a paused pipeline starts no runs and records what it skipped; runs in progress go on', async () => {
  holdRuns();
  const run = await services.runs.start({ caseId, agentId: 'clarifier', task: 'Work.', by: TEST_SETUP });
  await services.switches.pausePipeline('Tuning the rules.', ADMIN);
  const received = await services.messages.receive(customerMail());
  await services.pipeline.runOnce();
  assert.equal((await services.pipeline.ofCase(received!.case.id)).triggers[0]?.reason, 'The pipeline is paused');
  assert.equal((await services.runs.get(run.id)).status, 'running');

  await services.switches.resumePipeline(ADMIN);
  const later = await services.messages.receive(customerMail());
  await services.pipeline.runOnce();
  assert.equal((await services.runs.ofCase(later!.case.id)).length, 1, 'events after resuming start runs again');
});

test('switches need a reason and the right role, and every flip is audited', async () => {
  const switches = () => api.inject({ method: 'GET', url: '/api/switches' }, 'auditor');
  assert.deepEqual((await switches()).json<Switches>(), { halt: null, pipeline: null });

  assert.equal((await api.inject({ method: 'POST', url: '/api/switches/halt', payload: { reason: 'x' } }, 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'POST', url: '/api/switches/halt', payload: {} })).statusCode, 400);
  assert.equal((await api.inject({ method: 'POST', url: '/api/switches/halt', payload: { reason: '   ' } })).statusCode, 400);
  assert.equal((await api.inject({ method: 'POST', url: '/api/switches/pipeline', payload: { reason: 'x' } }, 'auditor')).statusCode, 403);

  const halted = await api.inject({ method: 'POST', url: '/api/switches/halt', payload: { reason: 'Drill.' } });
  assert.equal(halted.statusCode, 200, halted.body);
  assert.equal((await api.inject({ method: 'POST', url: '/api/switches/halt', payload: { reason: 'Again.' } })).statusCode, 409);
  assert.equal((await switches()).json<Switches>().halt?.reason, 'Drill.');
  assert.equal((await api.inject({ method: 'POST', url: '/api/switches/pipeline', payload: { reason: 'Drill.' } }, 'approver')).statusCode, 200);
  assert.equal((await api.inject({ method: 'POST', url: '/api/switches/halt/release' })).statusCode, 200);
  assert.equal((await api.inject({ method: 'POST', url: '/api/switches/pipeline/release' }, 'approver')).statusCode, 200);

  const audit = (await api.auditEntries()).filter((e) => e.subject.type === 'switch');
  assert.deepEqual(
    audit.map((e) => [e.eventType, e.subject.id, e.actor.id, e.payload.reason ?? null]),
    [
      ['switch.engaged', 'halt', 'admin', 'Drill.'],
      ['switch.engaged', 'pipeline', 'approver', 'Drill.'],
      ['switch.released', 'halt', 'admin', null],
      ['switch.released', 'pipeline', 'approver', null],
    ],
  );
});
