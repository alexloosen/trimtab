import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { claimNextQueuedRun, createRun, finishRun, type IncomingMessage } from '@trimtab/db';
import { parsePipeline } from '@trimtab/pipeline';
import type { Policy } from '@trimtab/policy';
import { createServices, DEFAULT_RUNNER_OPTIONS } from '../src/services/index.ts';
import { apiClient, TEST_SETUP, useTestApp, fixedPolicy } from './helpers.ts';
import { ScriptedLauncher, testRole } from './scripted-launcher.ts';

const context = useTestApp();
const api = apiClient(context);
const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-budgets-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));

let caseId: string;

beforeEach(async () => {
  await api.registerAgent('clarifier');
  caseId = (await api.openCase()).id;
});

test('proposals at the same moment cannot outrun an action budget together', async () => {
  const policy: Policy = {
    ...context.policy,
    budgets: [{ match: 'ticket.create', max: 2, per: 'hour', onExceed: 'deny', reason: 'Two tickets an hour are plenty.' }],
  };
  const services = createServices(context.pool, fixedPolicy(policy));
  const proposals = Array.from({ length: 6 }, (_, i) =>
    services.actions.propose({
      ...api.actionBody(caseId, { type: 'ticket.create', payload: { title: `Ticket ${i}` } }),
      agentId: 'clarifier',
    } as never),
  );
  const statuses = (await Promise.all(proposals)).map((action) => action.status).sort();
  assert.deepEqual(statuses, ['approved', 'approved', 'rejected', 'rejected', 'rejected', 'rejected']);
});

test("cost budgets limit each run and the agent's spending per period, and refuse runs when they are used up", async () => {
  const launcher = new ScriptedLauncher();
  let cost = 0.7;
  launcher.script = async () => ({ result: 'Done.', costUsd: cost });
  const policy: Policy = {
    ...context.policy,
    costBudgets: [
      { usd: 1, per: 'hour', reason: 'One dollar an hour for this agent.' },
      { usd: 0.5, per: 'run', reason: 'Half a dollar a run.' },
    ],
  };
  const services = createServices(context.pool, fixedPolicy(policy), {
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map([['clarifier', testRole('clarifier')]]),
      runsDir,
      onError: (e) => assert.fail(String(e)),
    },
  });
  const run = async () => {
    await services.runs.start({ caseId, agentId: 'clarifier', task: 'Work.', by: TEST_SETUP });
    await services.runs.settled();
  };

  await run();
  cost = 0.35;
  await run();
  assert.deepEqual(
    launcher.launches.map((spec) => spec.maxBudgetUsd),
    [0.5, 0.3],
    'the per-run budget first, then what is left of the hour',
  );
  await assert.rejects(run(), {
    name: 'PermissionError',
    message: 'Budget exhausted: clarifier may spend at most 1 USD per hour on runs (1.05 spent). One dollar an hour for this agent.',
  });
});

test('a pipeline that spent its daily budget pauses itself and opens an incident', async () => {
  const launcher = new ScriptedLauncher();
  await api.registerAgent('intake');
  const source = readFileSync(new URL('../../../pipelines/customer-request.yaml', import.meta.url), 'utf8').replace(
    'maxUsdPerDay: 20',
    'maxUsdPerDay: 1',
  );
  const services = createServices(context.pool, fixedPolicy(context.policy), {
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map([['intake', testRole('intake')]]),
      runsDir,
      onError: (e) => assert.fail(String(e)),
    },
    pipeline: { pipeline: parsePipeline(source), pollMs: 60_000, onError: (e) => assert.fail(String(e)) },
  });
  await services.pipeline.runOnce();

  // Earlier today, the pipeline's runs cost more than its limit.
  const earlier = await createRun(context.pool, {
    caseId,
    agentId: 'intake',
    task: 'Work.',
    workspace: null,
    startedBy: TEST_SETUP,
    runtime: 'claude-code',
    model: null,
    trigger: { pipelineVersion: 'customer-request@test', rule: 'intake-new-mail' },
  });
  await claimNextQueuedRun(context.pool, { hash: 'b'.repeat(64), expiresAt: new Date(Date.now() + 60_000) });
  await finishRun(context.pool, earlier.id, { status: 'succeeded', costUsd: 1.2 });

  const mail: IncomingMessage = {
    messageId: `${randomUUID()}@customer.example`,
    inReplyTo: null,
    references: [],
    from: { address: 'maria@customer.example', name: 'Maria' },
    to: ['support@trimtab.test'],
    subject: 'Export?',
    text: 'Can I export?',
    sentAt: new Date(),
  };
  const received = await services.messages.receive(mail);
  await services.pipeline.runOnce();

  assert.equal(launcher.launches.length, 0, 'no run starts');
  assert.match(
    (await services.switches.state()).pipeline?.reason ?? '',
    /^Budget exhausted: The pipeline's runs cost 1\.20 USD within a day; its limit is 1 USD\.$/,
  );
  const [trigger] = (await services.pipeline.ofCase(received!.case.id)).triggers;
  assert.deepEqual([trigger?.status, trigger?.reason], ['skipped', 'The pipeline is paused']);
  const [incident] = await services.incidents.list();
  assert.deepEqual(
    [incident?.trigger, incident?.switch, incident?.status],
    [{ kind: 'budget', rule: 'maxUsdPerDay' }, { kind: 'pipeline' }, 'contained'],
  );
});
