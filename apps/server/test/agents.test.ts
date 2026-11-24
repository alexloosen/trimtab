import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action, Agent } from '@trimtab/core';
import { apiClient, TEST_SETUP, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

test('registering an agent returns a token once and stores only its hash', async () => {
  const { agent, token } = await context.services.agents.register('intake', 'Reads mail', TEST_SETUP);
  assert.match(token, /^tt_[A-Za-z0-9_-]{43}$/);
  assert.deepEqual([agent.id, agent.description, agent.status, agent.hasToken], ['intake', 'Reads mail', 'active', true]);

  const stored = await context.pool.query<{ token_hash: string }>('SELECT token_hash FROM agents WHERE id = $1', ['intake']);
  assert.notEqual(stored.rows[0]?.token_hash, token);
  assert.equal(stored.rows[0]?.token_hash.length, 64);

  const listed = await api.inject({ method: 'GET', url: '/api/agents' });
  assert.deepEqual(listed.json<Agent[]>(), [agent]);
  assert.ok(!listed.body.includes(stored.rows[0]!.token_hash), 'the API must not expose the token hash');

  const entry = (await api.auditEntries()).at(-1);
  assert.deepEqual([entry?.eventType, entry?.subject.id, entry?.actor], ['agent.registered', 'intake', TEST_SETUP]);
});

test('agent ids are validated and unique', async () => {
  await assert.rejects(context.services.agents.register('Bad Agent', '', TEST_SETUP), { name: 'ValidationError' });
  await api.registerAgent('intake');
  await assert.rejects(context.services.agents.register('intake', '', TEST_SETUP), { name: 'ConflictError' });
});

test('the proposing agent comes from the token, not from the body', async () => {
  const token = await api.registerAgent('clarifier');
  await api.registerAgent('release');
  const opened = await api.openCase();

  const impersonating = await api.proposeRaw(token, { ...api.actionBody(opened.id), agentId: 'release' });
  assert.equal(impersonating.statusCode, 400, 'agentId is not an accepted field');

  const action = await api.propose(token, opened.id);
  assert.equal(action.agentId, 'clarifier');
});

test('proposals without a valid token are refused before the body is looked at', async () => {
  await api.registerAgent('clarifier');
  const opened = await api.openCase();
  const before = (await api.auditEntries()).length;

  const missing = await api.proposeRaw(null, api.actionBody(opened.id));
  assert.equal(missing.statusCode, 401);
  assert.equal(missing.headers['www-authenticate'], 'Bearer');

  for (const bad of ['tt_not-a-real-token', 'something-else']) {
    assert.equal((await api.proposeRaw(bad, api.actionBody(opened.id))).statusCode, 401);
  }
  assert.equal((await api.proposeRaw(null, { nonsense: true })).statusCode, 401, 'auth comes before validation');
  assert.equal((await api.auditEntries()).length, before);
});

test('a paused agent is refused until it is resumed', async () => {
  const token = await api.registerAgent('clarifier');
  const opened = await api.openCase();
  await context.services.switches.pauseAgent('clarifier', 'Test.', TEST_SETUP);

  const refused = await api.proposeRaw(token, api.actionBody(opened.id));
  assert.equal(refused.statusCode, 403);
  assert.match(refused.json<{ error: string }>().error, /paused/);
  await assert.rejects(context.services.switches.pauseAgent('clarifier', 'Test.', TEST_SETUP), { name: 'ConflictError' });

  await context.services.switches.resumeAgent('clarifier', TEST_SETUP);
  await api.propose(token, opened.id);

  const events = (await api.auditEntries()).filter((e) => e.subject.type === 'agent').map((e) => e.eventType);
  assert.deepEqual(events, ['agent.registered', 'agent.paused', 'agent.resumed']);
});

test('a paused agent cannot propose through the service either', async () => {
  await api.registerAgent('intake');
  const opened = await api.openCase();
  await context.services.switches.pauseAgent('intake', 'Test.', TEST_SETUP);
  await assert.rejects(
    context.services.actions.propose({ ...api.actionBody(opened.id), agentId: 'intake' }),
    { name: 'PermissionError' },
  );
});

test('rotating a token invalidates the old one at once', async () => {
  const oldToken = await api.registerAgent('clarifier');
  const opened = await api.openCase();
  const { token: newToken } = await context.services.agents.rotateToken('clarifier', TEST_SETUP);

  assert.equal((await api.proposeRaw(oldToken, api.actionBody(opened.id))).statusCode, 401);
  const action: Action = await api.propose(newToken, opened.id);
  assert.equal(action.agentId, 'clarifier');
  assert.equal((await api.auditEntries()).some((e) => e.eventType === 'agent.token_rotated'), true);
  assert.equal((await api.verify()).ok, true);
});

test('unknown agents are a 404', async () => {
  assert.equal((await api.inject({ method: 'GET', url: '/api/agents/nobody' }, 'auditor')).statusCode, 404);
  await assert.rejects(context.services.agents.rotateToken('nobody', TEST_SETUP), { name: 'NotFoundError' });
});

test('admins manage agents through the API; the actor is the logged-in admin', async () => {
  const created = await api.inject({ method: 'POST', url: '/api/agents', payload: { id: 'intake', description: 'Reads mail' } });
  assert.equal(created.statusCode, 201, created.body);
  const { agent, token } = created.json<{ agent: Agent; token: string }>();
  assert.equal(agent.id, 'intake');
  const opened = await api.openCase();
  await api.propose(token, opened.id, { type: 'mail.read' });

  assert.equal((await api.inject({ method: 'POST', url: '/api/agents/intake/pause', payload: {} })).statusCode, 400, 'a pause needs a reason');
  const paused = (await api.inject({ method: 'POST', url: '/api/agents/intake/pause', payload: { reason: 'Reads the wrong mailbox.' } })).json<Agent>();
  assert.deepEqual([paused.status, paused.pausedReason], ['paused', 'Reads the wrong mailbox.']);
  assert.equal((await api.proposeRaw(token, api.actionBody(opened.id))).statusCode, 403);
  assert.equal((await api.inject({ method: 'POST', url: '/api/agents/intake/resume' })).json<Agent>().status, 'active');

  const rotated = await api.inject({ method: 'POST', url: '/api/agents/intake/rotate' });
  const newToken = rotated.json<{ token: string }>().token;
  assert.equal((await api.proposeRaw(token, api.actionBody(opened.id))).statusCode, 401);
  await api.propose(newToken, opened.id, { type: 'mail.read' });

  const events = (await api.auditEntries()).filter((e) => e.subject.type === 'agent');
  assert.deepEqual(
    events.map((e) => [e.eventType, `${e.actor.type}:${e.actor.id}`]),
    [
      ['agent.registered', 'human:admin'],
      ['agent.paused', 'human:admin'],
      ['agent.resumed', 'human:admin'],
      ['agent.token_rotated', 'human:admin'],
    ],
  );
});

test('admins manage agents, approvers may pause them, everyone logged in can list them', async () => {
  await api.registerAgent('intake');
  const pause = (who: 'approver' | 'auditor') => api.inject({ method: 'POST', url: '/api/agents/intake/pause', payload: { reason: 'Looping.' } }, who);
  assert.equal((await pause('auditor')).statusCode, 403);
  assert.equal((await pause('approver')).statusCode, 200);
  for (const who of ['approver', 'auditor'] as const) {
    assert.equal((await api.inject({ method: 'POST', url: '/api/agents', payload: { id: 'x' } }, who)).statusCode, 403);
    assert.equal((await api.inject({ method: 'POST', url: '/api/agents/intake/rotate' }, who)).statusCode, 403);
    assert.equal((await api.inject({ method: 'GET', url: '/api/agents' }, who)).statusCode, 200);
  }
  assert.equal((await api.inject({ method: 'GET', url: '/api/agents' }, 'anonymous')).statusCode, 401);
});
