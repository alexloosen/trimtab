import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Action, Case } from '@trimtab/core';
import { createUser, getAction, getAuditHead, recordLoginSuccess, recoverySummary } from '@trimtab/db';
import { hashPassword, hashToken, newToken } from '../src/services/secrets.ts';
import { checkProjectConfiguration, projectAccess } from '../src/services/project-access.ts';
import { createServices } from '../src/services/index.ts';
import { apiClient, fixedPolicy, sessionHeaders, TEST_PASSWORD, TEST_SETUP, useTestApp } from './helpers.ts';

const alpha = 'team/alpha';
const beta = 'team/beta';
const rules = {
  administrators: ['admin'],
  repositories: {
    [alpha]: { users: { approver: 'approver', auditor: 'approver', peer: 'approver' }, agents: ['writer'], twoApprovals: ['pr.open'] },
    [beta]: { users: { reviewer: 'admin' }, agents: ['builder'] },
  },
} as const;
const configuration = projectAccess(JSON.stringify({ default: rules }));
const context = useTestApp({ projectAccess: configuration });
const api = apiClient(context);
const bearer = (token: string) => ({ authorization: 'Bearer ' + token });
let writer: string;
let builder: string;
let peer: string;
let reviewer: string;

async function login(id: string, role: 'admin' | 'approver') {
  await createUser(context.pool, { id, displayName: id, role, passwordHash: await hashPassword(TEST_PASSWORD), by: TEST_SETUP });
  const token = newToken('tts_');
  await recordLoginSuccess(context.pool, { userId: id, sessionTokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600000) });
  return token;
}

beforeEach(async () => {
  writer = await api.registerAgent('writer');
  builder = await api.registerAgent('builder');
  reviewer = await login('reviewer', 'admin');
  peer = await login('peer', 'approver');
});

async function open(token: string, title: string) {
  const response = await api.inject({ method: 'POST', url: '/api/cases', headers: bearer(token),
    payload: { title, description: title + ' private brief', externalRef: 'same-reference' } });
  assert.equal(response.statusCode, 201, response.body);
  return response.json<Case>();
}

function propose(token: string, caseId: string, repo: string) {
  return api.inject({ method: 'POST', url: '/api/actions', headers: bearer(token), payload: {
    caseId, type: 'pr.open', target: { repo, base: 'main', head: 'feature' }, payload: { title: 'Private draft' }, reason: 'Review the work',
  } });
}

function decide(token: string, action: Action, verb = 'approve') {
  return api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/' + verb, headers: sessionHeaders(token),
    payload: { revision: action.revision } });
}

test('the same ticket reference is independent in two repositories and retries find only their own case', async () => {
  const first = await open(writer, 'Alpha');
  const second = await open(builder, 'Beta');
  assert.equal(first.repository, alpha);
  assert.equal(second.repository, beta);
  const retry = await api.inject({ method: 'POST', url: '/api/cases', headers: bearer(writer),
    payload: { title: 'Retry', externalRef: 'same-reference' } });
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.json().id, first.id);
  const cases = (token: string) => api.inject({ method: 'GET', url: '/api/cases', headers: sessionHeaders(token) });
  assert.deepEqual((await cases(context.sessions.approver)).json<Case[]>().map(c => c.id), [first.id]);
  assert.deepEqual((await cases(reviewer)).json<Case[]>().map(c => c.id), [second.id]);
  assert.equal((await cases(context.sessions.admin)).json().length, 2);
  const session = await api.inject({ method: 'GET', url: '/api/auth/session' }, 'auditor');
  assert.deepEqual(session.json().user.projects, { tenantWide: false, repositories: { [alpha]: 'auditor' } });
  await checkProjectConfiguration(context.pool, rules);
  await assert.rejects(checkProjectConfiguration(context.pool, undefined), /Restore TRIMTAB_PROJECT_ACCESS/);
});

test('a project operator can request a stop only within their project and cannot change the reporter', async () => {
  const first = await open(writer, 'Alpha');
  const second = await open(builder, 'Beta');
  const base = '/api/cases/' + first.id;
  const grant = await api.inject({ method: 'POST', url: base + '/external-claims', headers: bearer(writer),
    payload: { executionId: 'ticket:7', step: 'implementation', requestRevision: 1, attempt: 1, controls: { stop: true } } });
  assert.equal(grant.statusCode, 200, grant.body);
  const path = '/external-runs/' + grant.json().externalRunId;
  const payload = { kind: 'stop', reason: 'Working on the wrong ticket' };
  const request = (id: string, token: string) => api.inject({ method: 'POST',
    url: '/api/cases/' + id + path + '/commands', headers: sessionHeaders(token), payload });
  assert.equal((await request(first.id, reviewer)).statusCode, 404);
  assert.equal((await request(second.id, reviewer)).statusCode, 404);
  assert.equal((await api.inject({ url: base + path + '/command', headers: bearer(builder) })).statusCode, 404);
  const result = await request(first.id, context.sessions.approver);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().status, 'queued');
  assert.equal((await decide(reviewer, result.json())).statusCode, 404);
  assert.equal((await decide(peer, result.json(), 'reject')).statusCode, 200);
  assert.equal((await api.inject({ url: base + path + '/command', headers: bearer(writer) })).json().command, null);
});

test('invalid deployment grants fail closed, including an agent assigned to two repositories', () => {
  assert.equal(projectAccess().size, 0);
  const valid = JSON.stringify({ default: rules });
  for (const bad of ['', '{}', 'null', '[]', '{', JSON.stringify({ default: { ...rules, administrators: [] } }),
    valid.replace(alpha, '../outside'), valid.replace(alpha, 'team/../alpha'), valid.replace('builder', 'writer'),
    valid.replace('pr.open', 'pr.opeen'), valid.replace('twoApprovals', 'twoApprovalsTypo')]) {
    assert.throws(() => projectAccess(bad), /Invalid TRIMTAB_PROJECT_ACCESS/);
  }
});

test('unassigned credentials cannot access work and legacy records stay with tenant administrators', async () => {
  const legacy = await context.services.cases.open({ title: 'Unbound', openedBy: TEST_SETUP });
  assert.equal((await api.inject({ method: 'GET', url: '/api/cases/' + legacy.case.id }, 'approver')).statusCode, 404);
  assert.equal((await api.inject({ method: 'GET', url: '/api/cases/' + legacy.case.id })).statusCode, 200);
  const unassigned = await login('unknown', 'admin');
  assert.equal((await api.inject({ method: 'GET', url: '/api/cases', headers: sessionHeaders(unassigned) })).statusCode, 403);
  const token = await api.registerAgent('unassigned');
  assert.equal((await api.inject({ method: 'POST', url: '/api/cases', headers: bearer(token), payload: { title: 'Hidden' } })).statusCode, 403);
});

test('a project admin cannot read, administer or decide another project through identifiers or tenant-wide exports', async () => {
  const opened = await open(writer, 'Alpha');
  const action = (await propose(writer, opened.id, alpha)).json<Action>();
  const head = await getAuditHead(context.pool);
  const headers = sessionHeaders(reviewer);
  for (const path of ['cases/' + opened.id, 'cases/' + opened.id + '/messages', 'cases/' + opened.id + '/runs', 'cases/' + opened.id + '/history',
    'cases/' + opened.id + '/artifacts', 'actions/' + action.id, 'actions/' + action.id + '/review-gate', 'audit?caseId=' + opened.id]) {
    const response = await api.inject({ method: 'GET', url: '/api/' + path, headers });
    assert.equal(response.statusCode, 404, path + ' ' + response.body);
    assert.doesNotMatch(response.body, /Alpha|Private draft/);
  }
  for (const path of ['audit', 'reports', 'cockpit', 'outbox', 'incidents', 'settings', 'users', 'policy/shadow-report']) {
    assert.equal((await api.inject({ method: 'GET', url: '/api/' + path, headers })).statusCode, 403, path);
  }
  assert.deepEqual((await api.inject({ method: 'GET', url: '/api/actions?limit=1', headers })).json(), []);
  assert.equal((await api.inject({ method: 'POST', url: '/api/cases/' + opened.id + '/step-control', headers,
    payload: { step: 'implementation', version: 0, held: true, reason: 'Inspect the build' } })).statusCode, 404);
  assert.equal((await api.inject({ method: 'DELETE', url: '/api/cases/' + opened.id, headers })).statusCode, 404);
  assert.equal((await decide(reviewer, action)).statusCode, 404);
  assert.equal((await decide(reviewer, action, 'reject')).statusCode, 404);
  assert.equal((await decide(context.sessions.auditor, action)).statusCode, 403);
  assert.deepEqual(await getAuditHead(context.pool), head);
});

test('poll selection only considers claims for the reporting agent’s repository even on matching ticket keys', async () => {
  const first = await open(writer, 'Alpha');
  await open(builder, 'Beta');
  const step = 'implementation';
  const granted = await api.inject({ method: 'POST', url: '/api/cases/' + first.id + '/external-claims',
    headers: bearer(writer), payload: { executionId: 'n8n:103', attempt: 1, step, requestRevision: 1 } });
  assert.equal(granted.json().outcome, 'start');
  const head = await getAuditHead(context.pool);
  const select = (token: string) => api.inject({ method: 'POST', url: '/api/external-claims/select',
    headers: bearer(token), payload: { step, candidates: [{ externalRef: 'same-reference', requestRevision: 1 }] } });
  assert.deepEqual((await select(writer)).json(), { reporterId: 'writer', selected: null });
  assert.deepEqual((await select(builder)).json(), { reporterId: 'builder', selected: 0 });
  assert.deepEqual(await getAuditHead(context.pool), head);
});

test('an agent and a human cannot redirect work to a different repository', async () => {
  const first = await open(writer, 'Alpha');
  const second = await open(builder, 'Beta');
  const head = await getAuditHead(context.pool);
  assert.equal((await propose(writer, second.id, alpha)).statusCode, 404);
  assert.equal((await propose(writer, first.id, beta)).statusCode, 403);
  assert.equal((await api.inject({ method: 'POST', url: '/api/cases', headers: bearer(writer),
    payload: { title: 'Forged', repository: beta } })).statusCode, 403);
  assert.equal((await api.inject({ method: 'POST', url: '/api/cases/' + second.id + '/notes',
    payload: { text: 'Not yours' } }, 'approver')).statusCode, 404);
  assert.deepEqual(await getAuditHead(context.pool), head);
  const action = (await propose(writer, first.id, alpha)).json<Action>();
  assert.equal((await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/amend',
    payload: { target: { ...action.target, repo: beta } } }, 'approver')).statusCode, 403);
});

test('a foreign agent or workspace is refused before a note or restart mutates the case', async () => {
  const opened = await open(builder, 'Beta');
  const head = await getAuditHead(context.pool);
  for (const [operation, payload] of [
    ['notes', { text: 'Wrong role', startRole: 'writer' }],
    ['restart', { agentId: 'builder', repo: alpha }],
  ] as const) {
    const response = await api.inject({ method: 'POST', url: '/api/cases/' + opened.id + '/' + operation, headers: sessionHeaders(reviewer), payload });
    assert.ok([403, 404].includes(response.statusCode), response.body);
    assert.deepEqual(await getAuditHead(context.pool), head);
  }
});

test('lists filter before applying limits and a project member can read its own evidence', async () => {
  const first = await open(writer, 'Alpha');
  const second = await open(builder, 'Beta');
  await propose(writer, first.id, alpha);
  const proposal = await propose(builder, second.id, beta);
  assert.equal(proposal.statusCode, 201);
  const headers = sessionHeaders(reviewer);
  const page = await api.inject({ method: 'GET', url: '/api/actions?limit=1', headers });
  assert.deepEqual(page.json<Action[]>().map(action => action.id), [proposal.json().id]);
  const audit = await api.inject({ method: 'GET', url: '/api/audit?caseId=' + second.id, headers });
  assert.equal(audit.statusCode, 200);
  assert.match(audit.body, /Beta/);
  assert.doesNotMatch(audit.body, /Alpha/);
  const removed = await api.inject({ method: 'DELETE', url: '/api/cases/' + second.id, headers });
  assert.equal(removed.statusCode, 200, removed.body);
  await assert.rejects(checkProjectConfiguration(context.pool, { ...rules, repositories: { [alpha]: rules.repositories[alpha] } }),
    /Restore TRIMTAB_PROJECT_ACCESS/);
});

test('one agent and one human never count as two votes, including concurrent clicks and edits', async () => {
  const opened = await open(writer, 'Alpha');
  const response = await propose(writer, opened.id, alpha);
  assert.equal(response.statusCode, 201, response.body);
  const action = response.json<Action>();
  assert.equal(action.status, 'queued');
  const beforeVote = await recoverySummary(context.pool);
  const votes = await Promise.all([decide(context.sessions.approver, action), decide(context.sessions.approver, action)]);
  assert.deepEqual(votes.map(v => v.statusCode).sort(), [200, 409]);
  const waiting = await getAction(context.pool, action.id);
  assert.equal(waiting.status, 'queued');
  assert.equal(waiting.firstApprovalBy, 'approver');
  assert.notEqual((await recoverySummary(context.pool)).workHash, beforeVote.workHash);
  assert.equal(waiting.decision, null);
  const amended = await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/amend',
    payload: { payload: { title: 'Updated draft' } } }, 'admin');
  assert.equal(amended.statusCode, 200, amended.body);
  const revision = amended.json<Action>();
  assert.equal(revision.firstApprovalBy, null);
  assert.equal((await decide(context.sessions.admin, revision)).statusCode, 403);
  assert.equal((await decide(peer, action)).statusCode, 409);
  assert.equal((await decide(peer, revision)).json().status, 'queued');
  assert.equal((await decide(context.sessions.approver, revision)).json().status, 'approved');
  const entries = (await context.services.audit.read({ caseId: opened.id })).entries;
  assert.deepEqual(entries.filter(e => e.eventType === 'action.approval_recorded').map(e => e.actor.id), ['approver', 'peer']);
  assert.ok(entries.filter(e => e.eventType === 'action.approval_recorded').every(e => e.policyVersion === action.policyVersion));
  assert.equal(entries.filter(e => e.eventType === 'action.approved').length, 1);
  const { events } = await context.services.cases.history(opened.id);
  assert.deepEqual(events.filter(event => event.subjectId === action.id).map(event => [event.kind, event.actor.id, event.revision]), [
    ['action.proposed', 'writer', 1],
    ['action.approval_recorded', 'approver', 1], ['action.amended', 'admin', 2],
    ['action.approval_recorded', 'peer', 2], ['action.approved', 'approver', 2],
  ]);
});

test('a project approval requirement cannot turn a policy denial into a queued action', async () => {
  const opened = await open(writer, 'Alpha');
  // The shipped policy has no grant for writer. Deployment grants can only restrict policy.
  const services = createServices(context.pool, fixedPolicy(context.defaultPolicy), {
    projectRules: rules, shadowMode: { enabled: true, match: [] },
  });
  const denied = await services.actions.propose({
    caseId: opened.id, agentId: 'writer', type: 'pr.open', target: { repo: alpha, base: 'main', head: 'feature' },
    payload: { title: 'Private draft' }, reason: 'Requires a policy grant',
  });
  assert.equal(denied.status, 'rejected');
  assert.equal((await decide(peer, denied)).statusCode, 409);
});

test('relaxing the deployment rules leaves two approvals mandatory on outstanding proposals', async () => {
  const opened = await open(writer, 'Alpha');
  const action = (await propose(writer, opened.id, alpha)).json<Action>();
  const services = createServices(context.pool, fixedPolicy(context.policy), {
    projectRules: { ...rules, repositories: { ...rules.repositories, [alpha]: { ...rules.repositories[alpha], twoApprovals: [] } } },
  });
  const first = await services.actions.decide(action.id, {
    approve: true, by: { type: 'human', id: 'peer' }, revision: action.revision,
  });
  assert.equal(first.status, 'queued');
  assert.equal(first.firstApprovalBy, 'peer');
  const second = await services.actions.decide(action.id, {
    approve: true, by: { type: 'human', id: 'approver' }, revision: action.revision,
  });
  assert.equal(second.status, 'approved');
});

test('a disabled approver no longer contributes a vote and rejection still stops the action', async () => {
  const opened = await open(writer, 'Alpha');
  const action = (await propose(writer, opened.id, alpha)).json<Action>();
  assert.equal((await decide(peer, action)).json().firstApprovalBy, 'peer');
  await context.services.users.disable('peer', TEST_SETUP);
  const replacement = await decide(context.sessions.approver, action);
  assert.equal(replacement.json().status, 'queued');
  assert.equal(replacement.json().firstApprovalBy, 'approver');
  assert.equal((await decide(context.sessions.admin, action, 'reject')).json().status, 'rejected');
});

test('project access preserves independent policy review with one administrator and refuses direct service bypasses', async () => {
  const opened = await open(writer, 'Alpha');
  const action = (await propose(writer, opened.id, alpha)).json<Action>();
  await context.services.users.disable('reviewer', TEST_SETUP);
  const services = createServices(context.pool, fixedPolicy(context.policy),
    { projectRules: rules, policyDirectActivate: true, shadowMode: { enabled: true, match: [] } });
  assert.deepEqual(await services.policyVersions.governanceStatus(),
    { activeAdminCount: 1, directActivationAllowed: false, directActivationForced: false });
  const activation = await api.inject({ method: 'POST', url: '/api/policy/activate',
    payload: { source: 'id: unreviewed', reason: 'Try direct activation', replaces: null } }, 'admin');
  assert.equal(activation.statusCode, 403, activation.body);
  await assert.rejects(services.actions.decide(action.id, {
    approve: true, by: { type: 'human', id: 'peer' }, revision: action.revision, channel: 'email',
  }), /console/);
  await assert.rejects(services.actions.propose({
    caseId: opened.id, agentId: 'builder', type: 'pr.open', target: action.target, payload: action.payload, reason: 'Wrong project',
  }), /not found/i);
  const before = await getAuditHead(context.pool);
  await assert.rejects(services.actions.propose({
    caseId: opened.id, agentId: 'writer', type: 'pr.open', target: action.target, payload: { ...action.payload, draft: false }, reason: 'Publish',
  }), /draft pull requests/);
  assert.deepEqual(await getAuditHead(context.pool), before);
});

test('MCP case tools enforce the same repository grant as the API', async t => {
  const first = await open(writer, 'Alpha');
  const second = await open(builder, 'Beta');
  const url = new URL('/mcp', await context.app.listen({ host: '127.0.0.1', port: 0 }));
  const client = new Client({ name: 'project-access-test', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers: bearer(writer) } }));
  t.after(() => client.close());
  assert.match(JSON.stringify(await client.callTool({ name: 'case_messages', arguments: { caseId: first.id } })), /Alpha private/);
  const result = await client.callTool({ name: 'case_messages', arguments: { caseId: second.id } });
  assert.equal(result.isError, true);
  assert.doesNotMatch(JSON.stringify(result), /Beta private/);
});
