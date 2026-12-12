import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { defaultCatalog, type Connector } from '@trimtab/connectors';
import { actionType } from '@trimtab/connectors';
import type { Action, Actor, IncidentDetail } from '@trimtab/core';
import { claimNextQueuedRun, createRun, finishRun } from '@trimtab/db';
import type { Policy } from '@trimtab/policy';
import { createServices, type Services } from '../src/services/index.ts';
import { apiClient, TEST_SETUP, useTestApp, fixedPolicy } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const APPROVER: Actor = { type: 'human', id: 'approver' };

/** Fails every ticket it is asked to create, like a broken ticket system. */
const brokenTickets: Connector = {
  id: 'broken-tickets',
  describe: () => ({ name: 'Test', real: true, details: [] }),
  actionTypes: [actionType('ticket.create')],
  execute: async () => {
    throw new Error('The ticket system answered 503');
  },
  // It could delete a ticket, so creating one stays T1 and runs on its own (ADR 0017).
  undo: [{ type: 'ticket.create', how: 'Deletes the ticket', restores: true }],
  compensate: async () => ({ summary: 'Deleted the ticket.' }),
};

let services: Services;
let policy: Policy;
let caseId: string;

beforeEach(async () => {
  // The shipped breakers, as an operator would run them.
  policy = { ...context.defaultPolicy, agents: null };
  services = createServices(context.pool, fixedPolicy(policy), { catalog: defaultCatalog([brokenTickets]) });
  await services.breakers.runOnce(); // the breakers start at the end of the log
  await api.registerAgent('clarifier');
  caseId = (await api.openCase()).id;
});

const propose = (overrides: Record<string, unknown> = {}): Promise<Action> =>
  services.actions.propose({ ...api.actionBody(caseId, { type: 'ticket.comment', ...overrides }), agentId: 'clarifier' } as never);

async function incidents(): Promise<IncidentDetail[]> {
  return Promise.all((await services.incidents.list()).map((incident) => services.incidents.get(incident.id)));
}

test('the same action proposed again and again is held, the agent paused and an incident opened', async () => {
  const first = await propose();
  await propose({ payload: { body: 'Something else.' } }); // not the same action
  const second = await propose();
  assert.deepEqual([first.status, second.status], ['approved', 'approved']);

  const third = await propose();
  assert.equal(third.status, 'queued', 'the action that trips the breaker is held for a person');
  assert.equal(third.riskReason, 'Circuit breaker same-action-again: The same action proposed three times in half an hour points to a loop.');

  const agent = await services.agents.get('clarifier');
  assert.deepEqual(
    [agent.status, agent.pausedReason],
    ['paused', 'Circuit breaker same-action-again: clarifier proposed the same ticket.comment 3 times within 30 minutes.'],
  );
  const [incident] = await incidents();
  assert.deepEqual(
    [incident?.status, incident?.trigger, incident?.switch, incident?.openedBy, incident?.agentId],
    [
      'contained',
      { kind: 'breaker', rule: 'same-action-again' },
      { kind: 'agent', agentId: 'clarifier' },
      { type: 'system', id: 'breaker' },
      'clarifier',
    ],
  );
  assert.deepEqual(
    incident?.links
      .filter((link) => link.type === 'action')
      .map((link) => link.id)
      .sort(),
    [first.id, second.id, third.id].sort(),
  );
  const opened = (await api.auditEntries()).find((e) => e.eventType === 'incident.opened');
  assert.equal(opened?.policyVersion, policy.version, 'the trip records the policy version whose rule tripped');
  await assert.rejects(propose(), { name: 'PermissionError' }, 'a paused agent proposes nothing');
});

test('people rejecting what an agent proposes, three of five times, trips the rejections breaker', async () => {
  const reject = async (body: string) => {
    const action = await services.actions.propose({ ...api.actionBody(caseId, { payload: { subject: 'Q', body } }), agentId: 'clarifier' } as never);
    await services.actions.decide(action.id, { revision: action.revision, approve: false, by: APPROVER, comment: 'No.' });
  };
  await reject('One.');
  await reject('Two.');
  await services.breakers.runOnce();
  assert.equal((await services.agents.get('clarifier')).status, 'active', 'two rejections are not a pattern yet');
  await reject('Three.');
  await services.breakers.runOnce();
  assert.equal((await services.agents.get('clarifier')).status, 'paused');
  const [incident] = await incidents();
  assert.deepEqual(
    [incident?.trigger, incident?.summary],
    [{ kind: 'breaker', rule: 'many-rejections' }, "3 of clarifier's last 3 decided actions were rejected."],
  );

  // A scope that is stopped already isn't tripped again: one problem, one incident.
  await services.breakers.runOnce();
  assert.equal((await incidents()).length, 1);
});

test('executions failing three times in a row trip the failures breaker', async () => {
  for (const title of ['A', 'B', 'C']) await propose({ type: 'ticket.create', payload: { title } });
  await services.execution.drain();
  await services.breakers.runOnce();
  const [incident] = await incidents();
  assert.deepEqual([incident?.trigger, incident?.summary], [{ kind: 'breaker', rule: 'failures-in-a-row' }, "clarifier's last 3 executions failed."]);
  assert.equal((await services.agents.get('clarifier')).status, 'paused');
});

test('runs costing more than the limit within the window trip the cost breaker, also for the pipeline', async () => {
  const costly = (usd: number) => async () => {
    const run = await createRun(context.pool, { caseId, agentId: 'clarifier', task: 'Work.', workspace: null, startedBy: TEST_SETUP, runtime: 'claude-code', model: null });
    await claimNextQueuedRun(context.pool, { hash: `${run.id}`.padEnd(64, '0'), expiresAt: new Date(Date.now() + 60_000) });
    await finishRun(context.pool, run.id, { status: 'succeeded', costUsd: usd });
  };
  services = createServices(
    context.pool,
    fixedPolicy({
      ...policy,
      breakers: [{ name: 'cost-spike', when: 'cost', usd: 5, minutes: 60, pause: 'pipeline', reason: 'Too expensive.' }],
    }),
  );
  await services.breakers.runOnce();
  await costly(3)();
  await services.breakers.runOnce();
  assert.equal((await services.switches.state()).pipeline, null);
  await costly(2.5)();
  await services.breakers.runOnce();
  const state = await services.switches.state();
  assert.equal(state.pipeline?.reason, "Circuit breaker cost-spike: clarifier's runs cost 5.50 USD within 60 minutes, more than 5 USD.");
  const [incident] = await incidents();
  assert.deepEqual([incident?.switch, incident?.links.filter((link) => link.type === 'run').length], [{ kind: 'pipeline' }, 2]);
});

test('what happened before the breakers started is not judged', async () => {
  const fresh = createServices(context.pool, fixedPolicy(policy), { catalog: defaultCatalog([brokenTickets]) });
  for (const title of ['A', 'B', 'C']) await propose({ type: 'ticket.create', payload: { title } });
  await services.execution.drain();
  // A new reader of the log (as after adding breakers to a running system) starts at its end.
  await context.pool.query(`DELETE FROM audit_cursors WHERE reader = 'breakers'`);
  await fresh.breakers.runOnce();
  assert.equal((await services.agents.get('clarifier')).status, 'active');
});
