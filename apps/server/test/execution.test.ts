import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { evidenceHash, type Action, type OutboxEntry } from '@trimtab/core';
import { simulateCompletionOutage } from '@trimtab/db/testing';
import { ConnectorCatalog, OutboxConnector, type ActionTypeSpec, type Connector } from '@trimtab/connectors';
import { loadConfig } from '../src/config.ts';
import { createServices, pipelineEventOf } from '../src/services/index.ts';
import { apiClient, useTestApp, fixedPolicy } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
let token: string;

beforeEach(async () => {
  token = await api.registerAgent('clarifier');
});

async function getAction(id: string): Promise<Action> {
  return (await api.inject({ method: 'GET', url: `/api/actions/${id}` }, 'auditor')).json<Action>();
}

async function executionEvents(actionId: string) {
  return (await api.auditEntries())
    .filter((e) => e.subject.id === actionId && e.eventType.startsWith('action.'))
    .map((e) => [e.eventType, `${e.actor.type}:${e.actor.id}`]);
}

test('an approved T2 action is executed only after approval, and its effect lands in the outbox', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  assert.equal(await context.services.execution.drain(), 0, 'queued actions are not executed');

  await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision } }, 'approver');
  assert.equal(await context.services.execution.drain(), 1);

  const executed = await getAction(action.id);
  assert.equal(executed.status, 'executed');
  assert.equal(executed.execution?.attempts, 1);
  assert.deepEqual(executed.execution?.result, { simulated: true, summary: 'Mail to customer@example.com: A question about your request' });

  const outbox = (await api.inject({ method: 'GET', url: '/api/outbox' }, 'auditor')).json<OutboxEntry[]>();
  assert.deepEqual(
    outbox.map((e) => [e.actionId, e.type, e.connector, e.summary]),
    [[action.id, 'mail.send', 'outbox', 'Mail to customer@example.com: A question about your request']],
  );

  assert.deepEqual(await executionEvents(action.id), [
    ['action.proposed', 'agent:clarifier'],
    ['action.evaluated', 'system:policy-engine'],
    ['action.approved', 'human:approver'],
    ['action.executing', 'system:executor'],
    ['action.executed', 'system:executor'],
  ]);
  assert.equal((await api.verify()).ok, true);
});

test('actions the policy approves on its own are executed without a human; rejected ones never', async () => {
  const opened = await api.openCase();
  const read = await api.propose(token, opened.id, { type: 'mail.read' });
  const ticket = await api.propose(token, opened.id, { type: 'ticket.create' });
  const payment = await api.propose(token, opened.id, { type: 'payment.card.charge' });

  assert.equal(await context.services.execution.drain(), 2);
  assert.deepEqual((await getAction(read.id)).execution?.result, { simulated: true, summary: 'Read-only: nothing changed.' });
  assert.equal((await getAction(ticket.id)).status, 'executed');
  assert.equal((await getAction(payment.id)).status, 'rejected');

  const outbox = (await api.inject({ method: 'GET', url: '/api/outbox' }, 'auditor')).json<OutboxEntry[]>();
  assert.deepEqual(outbox.map((e) => e.type), ['ticket.create'], 'reads leave no trace in the outbox');
});

test('a connector failure marks the action failed with the reason', async () => {
  const failing: Connector = {
    id: 'broken',
    describe: () => ({ name: 'Test', real: true, details: [] }),
    actionTypes: [{ type: 'mail.send', description: 'Always fails', target: { type: 'object' }, payload: { type: 'object' } } satisfies ActionTypeSpec],
    execute: async () => {
      throw new Error('SMTP server unreachable');
    },
  };
  const services = createServices(context.pool, fixedPolicy(context.policy), { catalog: new ConnectorCatalog([failing]) });
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision } }, 'approver');

  const failed = await services.execution.runOnce();
  assert.equal(failed?.status, 'failed');
  assert.equal(failed?.execution?.error, 'SMTP server unreachable');
  const entry = (await api.auditEntries()).at(-1);
  assert.deepEqual([entry?.eventType, entry?.payload], ['action.failed', {
    errorSha256: evidenceHash({ error: failed.execution.error }), attempt: 1, attemptId: action.id + ':1',
    effectId: action.id, connectorId: 'broken', uncertain: true,
  }]);
});

test('an execution interrupted by a crash is retried, without recording the effect twice', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision } }, 'approver');
  await context.services.execution.drain();

  // Simulate a crash after the effect but before "executed" was recorded.
  await context.pool.query(
    `UPDATE actions SET status = 'executing', execution_started_at = now() - interval '1 hour', execution_finished_at = NULL WHERE id = $1`,
    [action.id],
  );
  assert.equal(await context.services.execution.drain(), 1);
  const retried = await getAction(action.id);
  assert.deepEqual([retried.status, retried.execution?.attempts], ['executed', 2]);
  const outbox = (await api.inject({ method: 'GET', url: '/api/outbox' }, 'auditor')).json<OutboxEntry[]>();
  assert.equal(outbox.length, 1);
  const retry = (await api.auditEntries()).filter((e) => e.eventType === 'action.executing').at(-1);
  assert.deepEqual(retry?.payload, { attempt: 2, retry: true, effectId: action.id, attemptId: action.id + ':2', connectorId: 'outbox' });
});

test('an execution in progress is not picked up a second time', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  await api.inject({ method: 'POST', url: `/api/actions/${action.id}/approve`, payload: { revision: action.revision } }, 'approver');
  await context.pool.query(`UPDATE actions SET status = 'executing', execution_started_at = now() WHERE id = $1`, [action.id]);
  assert.equal(await context.services.execution.runOnce(), null);
});

test('parallel executors never execute the same action twice', async () => {
  const opened = await api.openCase();
  for (let i = 0; i < 10; i += 1) await api.propose(token, opened.id, { type: 'ticket.create', payload: { title: `Ticket ${i}` } });
  const second = createServices(context.pool, fixedPolicy(context.policy));
  const [a, b] = await Promise.all([context.services.execution.drain(), second.execution.drain()]);
  assert.equal(a + b, 10);
  const outbox = (await api.inject({ method: 'GET', url: '/api/outbox' }, 'auditor')).json<OutboxEntry[]>();
  assert.equal(outbox.length, 10);
  assert.equal((await api.verify()).ok, true);
});

test('proposals are checked against the catalog before the policy sees them', async () => {
  const opened = await api.openCase();
  const before = (await api.auditEntries()).length;
  const unknown = await api.proposeRaw(token, api.actionBody(opened.id, { type: 'mail.fax' }));
  assert.equal(unknown.statusCode, 400);
  assert.match(unknown.json<{ error: string }>().error, /Unknown action type mail\.fax/);
  const malformed = await api.proposeRaw(token, api.actionBody(opened.id, { target: { to: 'not-an-address' } }));
  assert.equal(malformed.statusCode, 400);
  assert.match(malformed.json<{ error: string }>().error, /target\.to must match pattern/);
  assert.equal((await api.auditEntries()).length, before, 'refused proposals leave no trace');
});

test('the catalog is readable for everyone logged in', async () => {
  const specs = (await api.inject({ method: 'GET', url: '/api/catalog' }, 'auditor')).json<(ActionTypeSpec & { undoable: boolean; connectorId: string })[]>();
  assert.equal(specs.find(s => s.type === 'ticket.create')?.connectorId, 'outbox');
  const types = specs.filter((s) => !s.type.endsWith('.undo')).map((s) => s.type);
  const internal = ['policy.change', 'worker.stop', 'worker.release_lock'];
  assert.deepEqual(types, [...new OutboxConnector().actionTypes.map((s) => s.type), ...internal].sort());
  assert.equal(specs.find(s => s.type === 'worker.stop')?.connectorId, 'worker-commands');
  assert.deepEqual(
    [specs.find((s) => s.type === 'ticket.create')?.undoable, specs.find((s) => s.type === 'mail.read')?.undoable],
    [true, false],
    'simulated effects can be undone in the outbox; reads changed nothing',
  );
  assert.ok(types.every((type) => specs.some((s) => s.type === `${type}.undo`) === specs.find((s) => s.type === type)?.undoable));
  assert.equal((await api.inject({ method: 'GET', url: '/api/catalog' }, 'anonymous')).statusCode, 401);
});

test('a required connector disappearing holds approved work and simulated effects cannot advance a strict pipeline', async () => {
  const config = loadConfig({ TRIMTAB_REQUIRED_REAL_ACTIONS: 'mail.send' });
  const strict = createServices(context.pool, fixedPolicy(context.policy), {
    config: { config, publicUrl: 'http://localhost:4100', anchorMinutes: 0 },
  });
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  await strict.actions.decide(action.id, { approve: true, by: { type: 'human', id: 'approver' }, revision: action.revision });
  assert.equal(await strict.execution.drain(), 0);
  assert.equal((await getAction(action.id)).status, 'approved');
  assert.equal((await strict.execution.outbox()).length, 0);
  assert.equal(strict.execution.modeFor('mail.send'), 'unavailable');
  assert.equal(strict.execution.modeFor('plan.propose'), 'internal');
  assert.equal(strict.execution.modeFor('ticket.create'), 'simulated');
  await context.services.execution.drain();
  const event = (await api.auditEntries()).find(entry => entry.subject.id === action.id && entry.eventType === 'action.executed');
  assert.ok(event);
  assert.equal(event.payload.mode, 'simulated');
  assert.equal(await pipelineEventOf(context.pool, event, false), null);
  assert.equal((await pipelineEventOf(context.pool, event, true))?.name, 'action.executed');
});

test('an uncertain real delivery cannot be resent by a replacement worker', async () => {
  const opened = await api.openCase();
  const action = await api.propose(token, opened.id);
  await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/approve', payload: { revision: action.revision } }, 'approver');
  let deliveries = 0;
  const remote: Connector = {
    id: 'real',
    describe: () => ({ real: true, name: 'Test', details: [] }),
    actionTypes: [{ type: 'mail.send', description: 'Delivery', target: { type: 'object' }, payload: { type: 'object' } }],
    execute: async () => { deliveries++; return { summary: 'Accepted', accepted: true }; },
  };
  const services = createServices(context.pool, fixedPolicy(context.policy), { catalog: new ConnectorCatalog([remote]) });
  await services.execution.runOnce();
  await context.pool.query(`UPDATE actions SET status = 'executing', execution_started_at = now() - interval '1 hour',
    execution_result = NULL, execution_finished_at = NULL WHERE id = $1`, [action.id]);
  await services.execution.drain();
  assert.equal(deliveries, 1);
  const stopped = await getAction(action.id);
  assert.match(stopped.execution?.error ?? '', /Reconcile/);
  assert.equal(stopped.execution?.attempts, 1);
  assert.equal((await api.auditEntries()).at(-1)?.eventType, 'action.failed');
});

test('a failed completion transaction leaves an accepted effect for reconciliation', async () => {
  const action = await api.propose(token, (await api.openCase()).id);
  await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/approve', payload: { revision: action.revision } }, 'approver');
  await simulateCompletionOutage(context.pool, true);
  try {
    await assert.rejects(context.services.execution.runOnce(), /simulate_storage_outage/);
    assert.equal((await getAction(action.id)).status, 'executing');
    assert.equal((await context.services.execution.outbox()).length, 1);
  } finally {
    await simulateCompletionOutage(context.pool, false);
  }
});
