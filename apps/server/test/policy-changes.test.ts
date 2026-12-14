import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { SERVER, type Action, type Case, type PolicyVersion } from '@trimtab/core';
import { parsePolicy } from '@trimtab/policy';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { createServices, StoredPolicy, type Services } from '../src/services/index.ts';
import { interruptCompletion, apiClient, sessionHeaders, useTestApp, type Who } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

// The shipped policy, stored in the database as in production: it grants Trimtab's agent
// policy.change and rates it T3.
let shipped: string;
let services: Services;
let app: FastifyInstance;
before(async () => {
  shipped = await readFile(loadConfig({}).policyFile, 'utf8');
  services = createServices(context.pool, new StoredPolicy(context.pool));
  app = buildApp({ pool: context.pool, policy: new StoredPolicy(context.pool) });
});
after(() => app.close());

beforeEach(async () => {
  await services.policyVersions.fromFile(shipped, 'default.yaml', SERVER);
});

/** The shipped policy with mail drafts reworded: a valid change that alters one line. */
const reworded = (text = 'A draft stays inside; nobody outside sees it.') => shipped.replace('A draft is not sent; nobody outside sees it.', text);

const inject = (method: 'GET' | 'POST', url: string, who: Who, payload?: Record<string, unknown>) =>
  app.inject({ method, url, payload, headers: who === 'anonymous' ? {} : sessionHeaders(context.sessions[who]) });

async function propose(source = reworded(), who: Who = 'admin'): Promise<Action> {
  const res = await inject('POST', '/api/policy/changes', who, { source, summary: 'Reword the draft rule.' });
  assert.equal(res.statusCode, 201, res.body);
  return res.json<Action>();
}

const decide = (action: Action, who: Who, approve = true) =>
  inject('POST', `/api/actions/${action.id}/${approve ? 'approve' : 'reject'}`, who, { revision: action.revision, comment: null });

test('an admin proposes a policy change; it waits as T3 on a case of its own, proposed by Trimtab for them', async () => {
  const action = await propose();
  assert.deepEqual(
    [action.type, action.status, action.riskTier, action.agentId, action.requestedBy?.id],
    ['policy.change', 'queued', 'T3', 'trimtab', 'admin'],
  );
  assert.equal(action.payload.replaces, (await services.policyVersions.active())?.seq);
  const changeCase = (await inject('GET', `/api/cases/${action.caseId}`, 'auditor')).json<Case>();
  assert.deepEqual([changeCase.title, changeCase.source], ['Policy change: Reword the draft rule.', 'policy']);
  // Nothing changes before someone approves it.
  assert.equal((await services.policy.current()).version, parsePolicy(shipped).version);
});

test('the proposer cannot approve the change; a second person can, and it applies without a restart', async () => {
  const action = await propose();
  const own = await decide(action, 'admin');
  assert.equal(own.statusCode, 403);
  assert.match(own.json<{ error: string }>().error, /needs a second person/);

  assert.equal((await decide(action, 'approver')).statusCode, 200);
  await services.execution.drain();
  const executed = await services.actions.get(action.id);
  assert.equal(executed.status, 'executed', JSON.stringify(executed.execution));
  assert.equal((await services.policy.current()).version, parsePolicy(reworded()).version);

  const [latest] = (await inject('GET', '/api/policy/versions', 'auditor')).json<PolicyVersion[]>();
  assert.equal(latest?.reason, 'Reword the draft rule.');
  assert.deepEqual(latest?.activatedBy, { type: 'system', id: 'executor' });
  assert.deepEqual(latest?.change, {
    actionId: action.id,
    caseId: action.caseId,
    requestedBy: { type: 'human', id: 'admin' },
    approvedBy: { type: 'human', id: 'approver' },
  });
  const activated = (await api.auditEntries()).filter((entry) => entry.eventType === 'policy.activated').at(-1);
  assert.equal(activated?.payload.actionId, action.id);
});

test('the proposer may withdraw the change by rejecting it', async () => {
  const action = await propose();
  assert.equal((await decide(action, 'admin', false)).statusCode, 200);
  assert.equal((await services.actions.get(action.id)).status, 'rejected');
});

test('a change based on a version that was replaced meanwhile fails, and the policy stays as it is', async () => {
  const first = await propose();
  const second = await propose(reworded('Drafts stay in the drafts folder.'));
  await decide(first, 'approver');
  await decide(second, 'approver');
  await services.execution.drain();
  assert.equal((await services.actions.get(first.id)).status, 'executed');
  const failed = await services.actions.get(second.id);
  assert.equal(failed.status, 'failed');
  assert.match(JSON.stringify(failed.execution), /not the one this change was based on/);
  assert.equal((await services.policy.current()).version, parsePolicy(reworded()).version);
});

test('a retried execution does not activate the change twice', async () => {
  const action = await propose();
  await decide(action, 'approver');
  await interruptCompletion(context.pool, services, action.id);
  await services.execution.drain();
  assert.equal((await services.actions.get(action.id)).status, 'executed');
  const before = await services.policyVersions.history();
  assert.equal(before.length, 2);
  const again = await services.policyVersions.activate({ source: reworded(), reason: 'Retry.', by: SERVER, replaces: 1, actionId: action.id });
  assert.equal(again.seq, before[0]?.seq);
  assert.equal((await services.policyVersions.history()).length, before.length);
});

test('a policy that would lower the bar for changing itself is refused', async () => {
  const lowered = shipped.replace(/- match: policy\.change\n {4}tier: T3/, '- match: policy.change\n    tier: T2');
  assert.notEqual(lowered, shipped);
  const res = await inject('POST', '/api/policy/changes', 'admin', { source: lowered, summary: 'Make policy changes routine.' });
  assert.equal(res.statusCode, 400);
  assert.match(res.json<{ error: string }>().error, /policy.change must stay T3/);
  await assert.rejects(services.policyVersions.activate({ source: lowered, reason: 'By hand.', by: SERVER, replaces: 1 }), /must stay T3/);
});

test('an invalid policy, one that changes nothing, or a change without a summary is refused', async () => {
  const refused = async (payload: Record<string, unknown>, message: RegExp) => {
    const res = await inject('POST', '/api/policy/changes', 'admin', payload);
    assert.equal(res.statusCode, 400, res.body);
    assert.match(res.json<{ error: string }>().error, message);
  };
  await refused({ source: 'id: broken', summary: 'Break it.' }, /invalid/);
  await refused({ source: shipped, summary: 'Same again.' }, /changes nothing/);
  await refused({ source: reworded(), summary: '   ' }, /what changes/);
});

test('only admins propose policy changes', async () => {
  assert.equal((await inject('POST', '/api/policy/changes', 'approver', { source: reworded(), summary: 'Mine.' })).statusCode, 403);
  assert.equal((await inject('POST', '/api/policy/changes', 'anonymous', { source: reworded(), summary: 'Mine.' })).statusCode, 401);
});

test('a policy change cannot be amended; it is rejected and proposed again instead', async () => {
  const action = await propose();
  const res = await inject('POST', `/api/actions/${action.id}/amend`, 'approver', { payload: { ...action.payload, summary: 'Changed.' } });
  assert.equal(res.statusCode, 400);
  assert.match(res.json<{ error: string }>().error, /reject it and ask for another/);
});

test('whoever changed a critical action before the decision cannot approve it either', async () => {
  const token = await api.registerAgent('release');
  const caseId = (await api.openCase()).id;
  const deploy = await api.propose(token, caseId, {
    type: 'deploy.production',
    target: { app: 'workouts', environment: 'production' },
    payload: { version: '1.4.0' },
  });
  assert.equal(deploy.riskTier, 'T3');
  const amended = await api.inject({ method: 'POST', url: `/api/actions/${deploy.id}/amend`, payload: { payload: { version: '1.4.1' } } }, 'approver');
  assert.equal(amended.statusCode, 200, amended.body);
  assert.equal((await api.inject({ method: 'POST', url: `/api/actions/${deploy.id}/approve`, payload: { revision: 2 } }, 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'POST', url: `/api/actions/${deploy.id}/approve`, payload: { revision: 2 } }, 'admin')).statusCode, 200);
});

test('undoing a policy change activates the version it replaced again, as T3 with four eyes', async () => {
  const before = await services.policyVersions.active();
  const change = await propose();
  await decide(change, 'approver');
  await services.execution.drain();
  const changed = await services.policyVersions.active();
  assert.notEqual(changed?.version, before?.version);

  const undo = await inject('POST', `/api/actions/${change.id}/undo`, 'admin', { reason: 'The old wording was clearer.' });
  assert.equal(undo.statusCode, 201, undo.body);
  const proposed = undo.json<Action>();
  assert.deepEqual([proposed.type, proposed.riskTier, proposed.status], ['policy.change.undo', 'T3', 'queued']);
  assert.equal((await decide(proposed, 'admin')).statusCode, 403, 'whoever asked for it cannot approve it');
  assert.equal((await decide(proposed, 'approver')).statusCode, 200);
  await services.execution.drain();

  const undone = await services.actions.get(proposed.id);
  assert.equal(undone.status, 'executed', JSON.stringify(undone.execution));
  const active = await services.policyVersions.active();
  assert.equal(active?.version, before?.version, 'the policy is the one before the change');
  assert.equal(active?.seq, (changed?.seq ?? 0) + 1, 'as a new version: the history keeps both');
  assert.equal(active?.reason, `Undoes policy version ${changed?.seq}: The old wording was clearer.`);
});
