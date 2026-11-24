import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Agent, IncidentDetail } from '@trimtab/core';
import { openIncident } from '@trimtab/db';
import { apiClient, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

let token: string;
let caseId: string;

beforeEach(async () => {
  token = await api.registerAgent('clarifier');
  caseId = (await api.openCase()).id;
});

const open = (payload: Record<string, unknown>, who: 'approver' | 'auditor' | 'admin' = 'approver') =>
  api.inject({ method: 'POST', url: '/api/incidents', payload }, who);

test('a person opens an incident about a case and an action, pausing the agent at once', async () => {
  const action = await api.propose(token, caseId);
  const opened = await open({
    title: 'Clarifier asks the same question twice',
    summary: 'Two identical mails in TT-1.',
    agentId: 'clarifier',
    caseIds: [caseId],
    actionIds: [action.id],
    pauseAgent: true,
  });
  assert.equal(opened.statusCode, 201, opened.body);
  const incident = opened.json<IncidentDetail>();
  assert.deepEqual(
    [incident.number, incident.status, incident.trigger, incident.switch, incident.openedBy],
    [1, 'contained', { kind: 'person' }, { kind: 'agent', agentId: 'clarifier' }, { type: 'human', id: 'approver' }],
  );
  assert.deepEqual(
    incident.links.map((link) => [link.type, link.caseId, link.label]),
    [
      ['action', caseId, 'TT-1: mail.send by clarifier (queued)'],
      ['case', caseId, 'TT-1: Customer wants a CSV export'],
    ],
  );

  const agent = (await api.inject({ method: 'GET', url: '/api/agents/clarifier' })).json<Agent>();
  assert.deepEqual([agent.status, agent.pausedReason], ['paused', 'Clarifier asks the same question twice']);
  const audit = (await api.auditEntries()).filter((e) => e.subject.type === 'incident');
  assert.deepEqual([audit[0]?.eventType, audit[0]?.payload.reference], ['incident.opened', 'INC-1']);
});

test('notes, containing and resolving: resolving can release the switch the incident flipped', async () => {
  const incident = (await open({ title: 'Odd tickets', agentId: 'clarifier' })).json<IncidentDetail>();
  assert.equal(incident.status, 'open', 'nothing was paused, so nothing is contained yet');
  const id = incident.id;

  const noted = await api.inject({ method: 'POST', url: `/api/incidents/${id}/notes`, payload: { text: 'Looking into the prompt.' } }, 'approver');
  assert.deepEqual(
    noted.json<IncidentDetail>().notes.map((n) => [n.author.id, n.text]),
    [['approver', 'Looking into the prompt.']],
  );
  assert.equal((await api.inject({ method: 'POST', url: `/api/incidents/${id}/contain` }, 'approver')).json<IncidentDetail>().status, 'contained');
  assert.equal((await api.inject({ method: 'POST', url: `/api/incidents/${id}/contain` }, 'approver')).statusCode, 409);

  const resolved = await api.inject({ method: 'POST', url: `/api/incidents/${id}/resolve`, payload: { resolution: 'Prompt fixed.' } }, 'approver');
  assert.deepEqual(resolved.json<IncidentDetail>().resolved?.resolution, 'Prompt fixed.');
  assert.equal(
    (await api.inject({ method: 'POST', url: `/api/incidents/${id}/resolve`, payload: { resolution: 'Again.' } }, 'approver')).statusCode,
    409,
  );

  // With a flipped switch: release it while resolving, or leave it engaged.
  const paused = (await open({ title: 'Loop', agentId: 'clarifier', pauseAgent: true })).json<IncidentDetail>();
  await api.inject({ method: 'POST', url: `/api/incidents/${paused.id}/resolve`, payload: { resolution: 'Fixed.', release: true } }, 'approver');
  assert.equal((await api.inject({ method: 'GET', url: '/api/agents/clarifier' })).json<Agent>().status, 'active');

  const audit = (await api.auditEntries()).filter((e) => e.subject.type === 'incident').map((e) => e.eventType);
  assert.deepEqual(audit, ['incident.opened', 'incident.noted', 'incident.contained', 'incident.resolved', 'incident.opened', 'incident.resolved']);
  assert.doesNotMatch(JSON.stringify(await api.auditEntries()), /Looking into the prompt/, 'notes stay out of the audit log');

  const unresolved = await api.inject({ method: 'GET', url: '/api/incidents?unresolved=true' }, 'auditor');
  assert.deepEqual(unresolved.json(), []);
});

test('only approvers open incidents; lifting a halt from one needs an admin', async () => {
  assert.equal((await open({ title: 'x' }, 'auditor')).statusCode, 403);
  assert.equal((await api.inject({ method: 'GET', url: '/api/incidents' }, 'auditor')).statusCode, 200);
  assert.equal((await open({ title: 'x', pauseAgent: true })).statusCode, 400, 'pausing needs an agent');
  assert.equal((await open({ title: 'x', caseIds: ['00000000-0000-4000-8000-000000000000'] })).statusCode, 404);
  assert.equal((await open({ title: '  ' })).statusCode, 400);

  // As a breaker will open it in package 3: with the halt already engaged.
  await context.services.switches.halt('Breaker drill.', { type: 'system', id: 'breaker' });
  const halted = await openIncident(context.pool, {
    title: 'Too many failures',
    summary: '',
    trigger: { kind: 'breaker', rule: 'failures' },
    agentId: null,
    switch: { kind: 'halt' },
    links: [],
    by: { type: 'system', id: 'breaker' },
  });
  assert.equal(halted.status, 'contained');
  const resolve = (who: 'approver' | 'admin') =>
    api.inject({ method: 'POST', url: `/api/incidents/${halted.id}/resolve`, payload: { resolution: 'Done.', release: true } }, who);
  assert.equal((await resolve('approver')).statusCode, 403);
  assert.equal((await resolve('admin')).statusCode, 200);
  assert.equal((await context.services.switches.state()).halt, null);
});
