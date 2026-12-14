import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import type { Action, AuditEntry } from '@trimtab/core';
import { createPool, createUser, migrate, recordLoginSuccess, type Pool } from '@trimtab/db';
import { expireChatLinks, resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig, loadPolicy } from '../src/config.ts';
import {
  buildSlackApprovalMessage,
  buildTeamsApprovalCard,
  verifySlackSignature,
  verifyTeamsSignature,
} from '../src/services/chat-approval-service.ts';
import { hashPassword, hashToken, newToken } from '../src/services/secrets.ts';
import { CSRF_HEADER, SESSION_COOKIE } from '../src/routes/auth.ts';
import { fixedPolicy, TEST_PASSWORD, TEST_SETUP } from './helpers.ts';

const SLACK_SECRET = 'test-slack-signing-secret';
const TEAMS_SECRET = 'test-teams-signing-secret';

interface CapturedWebhook {
  path: string;
  body: Record<string, unknown>;
}

const received: CapturedWebhook[] = [];
let webhookServer: Server;
let webhookBaseUrl: string;
let pool: Pool;
let app: FastifyInstance;
let sessions: Record<'admin' | 'approver' | 'auditor', string>;
let passwordHash: string;

function signSlack(rawBody: string, secret = SLACK_SECRET, ts = Math.floor(Date.now() / 1000)): Record<string, string> {
  const timestamp = String(ts);
  const sig = `v0=${createHmac('sha256', secret).update(`v0:${timestamp}:${rawBody}`, 'utf8').digest('hex')}`;
  return { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': sig };
}

function signTeams(rawBody: string, secret = TEAMS_SECRET, ts = Math.floor(Date.now() / 1000)): Record<string, string> {
  const timestamp = String(ts);
  const sig = `sha256=${createHmac('sha256', secret).update(`${timestamp}:${rawBody}`, 'utf8').digest('hex')}`;
  return { 'x-trimtab-teams-timestamp': timestamp, 'x-trimtab-teams-signature': sig };
}

function authHeaders(who: 'admin' | 'approver' | 'auditor') {
  return { cookie: `${SESSION_COOKIE}=${sessions[who]}`, [CSRF_HEADER]: '1' };
}

async function waitForWebhooks(expectedCount: number, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (received.length < expectedCount && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

before(async () => {
  webhookServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received.push({
        path: req.url ?? '',
        body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
      });
      res.statusCode = 200;
      res.end('ok');
    });
  });
  await new Promise<void>((resolve) => webhookServer.listen(0, '127.0.0.1', resolve));
  const address = webhookServer.address();
  assert.ok(address && typeof address === 'object');
  webhookBaseUrl = `http://127.0.0.1:${address.port}`;

  pool = createPool(testDatabaseUrl());
  passwordHash = await hashPassword(TEST_PASSWORD);
  const defaultPolicy = await loadPolicy(loadConfig({}).policyFile);
  const policy = { ...defaultPolicy, agents: null, breakers: [] };
  app = buildApp({
    pool,
    policy: fixedPolicy(policy),
    publicUrl: 'https://trimtab.example.test',
    chat: {
      slack: { webhookUrl: `${webhookBaseUrl}/slack`, signingSecret: SLACK_SECRET },
      teams: { webhookUrl: `${webhookBaseUrl}/teams`, signingSecret: TEAMS_SECRET },
    },
  });
  await app.ready();
});

beforeEach(async () => {
  received.length = 0;
  await resetDatabase(pool);
  await migrate(pool);
  sessions = {} as Record<'admin' | 'approver' | 'auditor', string>;
  for (const role of ['admin', 'approver', 'auditor'] as const) {
    await createUser(pool, { id: role, displayName: `Test ${role}`, role, passwordHash, by: TEST_SETUP });
    const token = newToken('tts_');
    await recordLoginSuccess(pool, { userId: role, sessionTokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) });
    sessions[role] = token;
  }
});

after(async () => {
  await app?.close();
  await pool?.end();
  await new Promise<void>((resolve) => webhookServer?.close(() => resolve()));
});

test('Slack and Teams HMAC verification rejects tampered bodies, stale timestamps, and missing secrets', () => {
  const now = 1_750_000_000_000;
  const ts = String(Math.floor(now / 1000));
  const body = 'payload=%7B%7D';
  const validSlack = `v0=${createHmac('sha256', SLACK_SECRET).update(`v0:${ts}:${body}`).digest('hex')}`;
  assert.equal(verifySlackSignature(body, ts, validSlack, SLACK_SECRET, now), true);
  assert.equal(verifySlackSignature(`${body}x`, ts, validSlack, SLACK_SECRET, now), false);
  assert.equal(verifySlackSignature(body, String(Number(ts) - 600), validSlack, SLACK_SECRET, now), false);
  assert.equal(verifySlackSignature(body, ts, validSlack, null, now), false);

  const validTeams = `sha256=${createHmac('sha256', TEAMS_SECRET).update(`${ts}:${body}`).digest('hex')}`;
  assert.equal(verifyTeamsSignature(body, ts, validTeams, TEAMS_SECRET, now), true);
  assert.equal(verifyTeamsSignature(`${body}x`, ts, validTeams, TEAMS_SECRET, now), false);
  assert.equal(verifyTeamsSignature(body, String(Number(ts) + 600), validTeams, TEAMS_SECRET, now), false);
});

test('card builders render Approve/Reject buttons for T2 and console-only links for T3', () => {
  const baseAction: Action = {
    revision: 1,
    id: '00000000-0000-4000-8000-000000000001',
    caseId: '00000000-0000-4000-8000-000000000010',
    agentId: 'clarifier',
    type: 'mail.send',
    target: { to: 'customer@example.com' },
    payload: { subject: 'Hello', body: 'Short question.' },
    reason: 'Ask customer to confirm order.',
    compensation: null,
    riskTier: 'T2',
    riskReason: 'External mail',
    status: 'queued',
    policyVersion: 'default@abc',
    decision: null,
    execution: null,
    amendment: null,
    runId: null,
    requestedBy: null,
    createdAt: '2026-12-10T00:00:00.000Z',
    updatedAt: '2026-12-10T00:00:00.000Z',
  };
  const caseInfo = { id: baseAction.caseId, number: 7, title: 'Customer question' };

  const slackT2 = buildSlackApprovalMessage(baseAction, caseInfo, 'https://trimtab.example.test');
  const slackT2Json = JSON.stringify(slackT2);
  assert.match(slackT2Json, /trimtab_approve/);
  assert.match(slackT2Json, /trimtab_reject/);
  assert.match(slackT2Json, /https:\/\/trimtab\.example\.test\/#\/cases\//);

  const slackT3 = buildSlackApprovalMessage({ ...baseAction, riskTier: 'T3' }, caseInfo, 'https://trimtab.example.test');
  const slackT3Json = JSON.stringify(slackT3);
  assert.doesNotMatch(slackT3Json, /trimtab_approve/);
  assert.doesNotMatch(slackT3Json, /trimtab_reject/);
  assert.match(slackT3Json, /four-eyes/);

  const teamsT2 = buildTeamsApprovalCard(baseAction, caseInfo, 'https://trimtab.example.test');
  assert.match(JSON.stringify(teamsT2), /"decision":"approve"/);
  assert.match(JSON.stringify(teamsT2), /"decision":"reject"/);

  const teamsT3 = buildTeamsApprovalCard({ ...baseAction, riskTier: 'T3' }, caseInfo, 'https://trimtab.example.test');
  assert.doesNotMatch(JSON.stringify(teamsT3), /"decision":"approve"/);
  assert.match(JSON.stringify(teamsT3), /Action\.OpenUrl/);
});

type Member = keyof typeof sessions;
type Channel = 'slack' | 'teams';

async function startLink(who: Member, channel: Channel) {
  const request = await app.inject({ method: 'POST', url: '/api/auth/chat-links/' + channel + '/start', headers: authHeaders(who) });
  assert.equal(request.statusCode, 201);
  assert.equal(request.headers['cache-control'], 'no-store');
  return request.json<{ id: string; code: string }>();
}

function reply(channel: Channel, code: string, user: string, valid = true, tenant = '') {
  const body = channel === 'slack' ? new URLSearchParams({ command: '/trimtab-link', user_id: user, text: code }).toString()
    : JSON.stringify({ command: 'trimtab-link', code, userId: user });
  const signatures = channel === 'slack' ? signSlack(body) : signTeams(body);
  return app.inject({ method: 'POST', url: '/api/integrations/' + tenant + channel + '/link',
    headers: { 'content-type': channel === 'slack' ? 'application/x-www-form-urlencoded' : 'application/json', ...(valid && signatures) },
    payload: body });
}

function confirm(who: Member, channel: Channel, id: string) {
  return app.inject({ method: 'POST', url: '/api/auth/chat-links/' + channel + '/confirm', headers: authHeaders(who), payload: { id } });
}

async function link(who: Member, channel: Channel, externalId: string) {
  const { id, code } = await startLink(who, channel);
  assert.equal((await reply(channel, code, externalId)).statusCode, 200);
  assert.equal((await confirm(who, channel, id)).statusCode, 200);
}

test('self-service and administrator contact edits cannot grant unverified chat authority', async () => {
  for (const url of ['/api/auth/contact', '/api/users/approver/contact']) {
    const response = await app.inject({ method: 'POST', url, headers: authHeaders('admin'),
      payload: { email: null, notifyByEmail: false, slackUserId: 'FORGED' } });
    assert.equal(response.statusCode, 400);
  }
  assert.equal((await app.inject({ method: 'POST', url: '/api/auth/chat-links/slack/start' })).statusCode, 401);
});

test('a chat link needs one signed reply and confirmation from the originating live session', async () => {
  const { id, code } = await startLink('approver', 'slack');
  const status = () => app.inject({ method: 'GET', url: '/api/auth/chat-links', headers: authHeaders('approver') });
  assert.ok(!(await status()).body.includes(code));
  assert.equal((await confirm('approver', 'slack', id)).statusCode, 409);
  assert.equal((await reply('slack', code, 'U_TEST', false)).statusCode, 401);
  assert.equal((await reply('slack', code, 'U_TEST', true, 'unknown/')).statusCode, 401);
  assert.equal((await reply('teams', code, 'U_TEST')).statusCode, 409);
  const responses = await Promise.all([reply('slack', code, 'U_TEST'), reply('slack', code, 'U_TEST')]);
  assert.deepEqual(responses.map(res => res.statusCode).sort(), [200, 409]);
  assert.equal((await confirm('admin', 'slack', id)).statusCode, 409);
  const original = sessions.approver;
  sessions.approver = newToken('tts_');
  await recordLoginSuccess(pool, { userId: 'approver', sessionTokenHash: hashToken(sessions.approver), expiresAt: new Date(Date.now() + 60000) });
  assert.equal((await confirm('approver', 'slack', id)).statusCode, 409);
  sessions.approver = original;
  const state = (await status()).json()[0];
  assert.equal(state.linkedId, null);
  assert.equal(state.pending.externalUserId, 'U_TEST');
  assert.equal((await confirm('approver', 'slack', id)).statusCode, 200);
  assert.equal((await confirm('approver', 'slack', id)).statusCode, 409);
  assert.equal((await status()).json()[0].linkedId, 'U_TEST');
  const other = await startLink('admin', 'slack');
  assert.equal((await reply('slack', other.code, 'U_TEST')).statusCode, 200);
  assert.equal((await confirm('admin', 'slack', other.id)).statusCode, 409);
  const unlink = await app.inject({ method: 'DELETE', url: '/api/auth/chat-links/slack', headers: authHeaders('approver') });
  assert.equal(unlink.statusCode, 200);
  assert.equal((await status()).json()[0].linkedId, null);
  assert.equal((await reply('slack', code, 'U_TEST')).statusCode, 409);
  const audit = await app.inject({ method: 'GET', url: '/api/audit', headers: authHeaders('admin') });
  assert.match(audit.body, /user.chat_linked/);
  assert.match(audit.body, /user.chat_unlinked/);
  assert.ok(!audit.body.includes(code) && !audit.body.includes(hashToken(code)));
});

test('replacement, expiry and deactivation invalidate pending challenges and previously linked accounts', async () => {
  const old = await startLink('approver', 'teams');
  const fresh = await startLink('approver', 'teams');
  assert.equal((await reply('teams', old.code, 'teams-test')).statusCode, 409);
  await expireChatLinks(pool);
  assert.equal((await reply('teams', fresh.code, 'teams-test')).statusCode, 409);
  await link('approver', 'teams', 'teams-test');
  const pending = await startLink('approver', 'slack');
  for (const status of ['disabled', 'active']) {
    const response = await app.inject({ method: 'PATCH', url: '/api/users/approver', headers: authHeaders('admin'), payload: { status } });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().teamsUserId, null);
  }
  assert.equal((await reply('slack', pending.code, 'U_TEST')).statusCode, 409);
  assert.equal((await confirm('approver', 'slack', pending.id)).statusCode, 401);
});

test('a late confirmation fails and an administrator can revoke a verified Teams link', async () => {
  const challenge = await startLink('approver', 'teams');
  await reply('teams', challenge.code, 'Teams-Approver');
  await expireChatLinks(pool);
  assert.equal((await confirm('approver', 'teams', challenge.id)).statusCode, 409);
  await link('approver', 'teams', 'Teams-Approver');
  const duplicate = await startLink('admin', 'teams');
  await reply('teams', duplicate.code, 'teams-approver');
  assert.equal((await confirm('admin', 'teams', duplicate.id)).statusCode, 409);
  const remove = (who: Member) => app.inject({ method: 'DELETE', url: '/api/users/approver/chat-links/teams', headers: authHeaders(who) });
  assert.equal((await remove('auditor')).statusCode, 403);
  assert.equal((await remove('admin')).statusCode, 200);
  const current = await app.inject({ method: 'GET', url: '/api/auth/session', headers: authHeaders('approver') });
  assert.equal(current.json().user.teamsUserId, null);
});

test('queued T2 actions deliver Slack & Teams cards and signed callbacks decide them with verified user mapping and audit trail', async () => {
  await link('approver', 'slack', 'U_APPROVER');
  await link('approver', 'teams', 'teams-approver-1');
  await link('auditor', 'slack', 'U_AUDITOR');

  // Register agent and open a case.
  const agentRes = await app.inject({
    method: 'POST',
    url: '/api/agents',
    headers: authHeaders('admin'),
    payload: { id: 'clarifier', description: 'Clarifier' },
  });
  const agentToken = agentRes.json<{ token: string }>().token;
  const caseRes = await app.inject({
    method: 'POST',
    url: '/api/cases',
    headers: authHeaders('admin'),
    payload: { title: 'Order clarification', source: 'console' },
  });
  const caseId = caseRes.json<{ id: string }>().id;

  // Propose T2 mail.send -> delivered to both Slack and Teams webhooks.
  const prop1 = await app.inject({
    method: 'POST',
    url: '/api/actions',
    headers: { authorization: `Bearer ${agentToken}` },
    payload: {
      caseId,
      type: 'mail.send',
      target: { to: 'client@example.test' },
      payload: { subject: 'Confirm specs', body: 'Please confirm column names.' },
      reason: 'Need clarification before coding.',
    },
  });
  assert.equal(prop1.statusCode, 201, prop1.body);
  const action1 = prop1.json<Action>();
  assert.equal(action1.status, 'queued');
  assert.equal(action1.riskTier, 'T2');

  await waitForWebhooks(2);
  assert.equal(received.length, 2);
  assert.ok(received.some((r) => r.path === '/slack' && JSON.stringify(r.body).includes('trimtab_approve')));
  assert.ok(received.some((r) => r.path === '/teams' && JSON.stringify(r.body).includes('Action.Submit')));

  // Unsigned Slack callback is rejected with 401.
  const badSig = await app.inject({
    method: 'POST',
    url: '/api/integrations/slack/interact',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: 'payload=%7B%7D',
  });
  assert.equal(badSig.statusCode, 401);

  // Unmapped Slack user is refused (403) and audited as approval.chat_refused.
  const unmappedBody = `payload=${encodeURIComponent(
    JSON.stringify({
      user: { id: 'U_STRANGER' },
      actions: [{ action_id: 'trimtab_approve', value: JSON.stringify({ actionId: action1.id, revision: action1.revision, decision: 'approve' }) }],
    }),
  )}`;
  const unmappedRes = await app.inject({
    method: 'POST',
    url: '/api/integrations/slack/interact',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...signSlack(unmappedBody) },
    payload: unmappedBody,
  });
  assert.equal(unmappedRes.statusCode, 403, unmappedRes.body);

  // Auditor cannot approve via Slack (403).
  const auditorBody = `payload=${encodeURIComponent(
    JSON.stringify({
      user: { id: 'U_AUDITOR' },
      actions: [{ action_id: 'trimtab_approve', value: JSON.stringify({ actionId: action1.id, revision: action1.revision, decision: 'approve' }) }],
    }),
  )}`;
  const auditorRes = await app.inject({
    method: 'POST',
    url: '/api/integrations/slack/interact',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...signSlack(auditorBody) },
    payload: auditorBody,
  });
  assert.equal(auditorRes.statusCode, 403, auditorRes.body);

  // Mapped approver approves via Slack!
  const approveSlackBody = `payload=${encodeURIComponent(
    JSON.stringify({
      user: { id: 'U_APPROVER' },
      actions: [{ action_id: 'trimtab_approve', value: JSON.stringify({ actionId: action1.id, revision: action1.revision, decision: 'approve', comment: 'Ship it' }) }],
    }),
  )}`;
  const slackOk = await app.inject({
    method: 'POST',
    url: '/api/integrations/slack/interact',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...signSlack(approveSlackBody) },
    payload: approveSlackBody,
  });
  assert.equal(slackOk.statusCode, 200, slackOk.body);
  assert.equal(slackOk.json<{ decision: string }>().decision, 'approved');

  // Propose a second T2 action and reject it via Microsoft Teams!
  const prop2 = await app.inject({
    method: 'POST',
    url: '/api/actions',
    headers: { authorization: `Bearer ${agentToken}` },
    payload: {
      caseId,
      type: 'mail.send',
      target: { to: 'client@example.test' },
      payload: { subject: 'Follow up 2', body: 'Second question.' },
      reason: 'Second clarification.',
    },
  });
  const action2 = prop2.json<Action>();
  const teamsRejectBody = JSON.stringify({
    userId: 'teams-approver-1',
    actionId: action2.id, revision: action2.revision,
    decision: 'reject',
    comment: 'Too verbose',
  });
  const teamsOk = await app.inject({
    method: 'POST',
    url: '/api/integrations/teams/interact',
    headers: { 'content-type': 'application/json', ...signTeams(teamsRejectBody) },
    payload: teamsRejectBody,
  });
  assert.equal(teamsOk.statusCode, 200, teamsOk.body);
  assert.equal(teamsOk.json<{ decision: string }>().decision, 'rejected');

  // Propose a T3 action (db.migrate or pr.merge is T2; deploy.prod / policy.change is T3).
  // Use a policy.change action via /api/policy/changes (always T3!).
  const propT3 = await app.inject({
    method: 'POST',
    url: '/api/actions',
    headers: { authorization: `Bearer ${agentToken}` },
    payload: {
      caseId,
      type: 'pr.merge',
      target: { repo: 'acme/app', pr: 42, base: 'main', headSha: 'a'.repeat(40) },
      payload: { method: 'squash' },
      reason: 'Merge release.',
    },
  });
  assert.equal(propT3.statusCode, 201, propT3.body);
  const actionT3 = propT3.json<Action>();
  // Force risk_tier = 'T3' on actionT3 in DB to verify chat service enforces T3 console-only rule.
  await pool.query("UPDATE actions SET risk_tier = 'T3' WHERE id = $1", [actionT3.id]);
  const t3AttemptBody = JSON.stringify({ userId: 'teams-approver-1', actionId: actionT3.id, revision: actionT3.revision, decision: 'approve' });
  const t3Refused = await app.inject({
    method: 'POST',
    url: '/api/integrations/teams/interact',
    headers: { 'content-type': 'application/json', ...signTeams(t3AttemptBody) },
    payload: t3AttemptBody,
  });
  assert.equal(t3Refused.statusCode, 403, t3Refused.body);
  assert.match(t3Refused.body, /four-eyes/i);

  // Verify audit log entries record channels 'slack' and 'teams' plus refused attempts, and chain verifies!
  const auditEntries = (
    await app.inject({ method: 'GET', url: '/api/audit', headers: authHeaders('auditor') })
  ).json<{ entries: AuditEntry[] }>().entries;
  assert.ok(auditEntries.some((e) => e.eventType === 'action.approved' && e.payload.channel === 'slack' && e.payload.viaExternalUserId === 'U_APPROVER'));
  assert.ok(auditEntries.some((e) => e.eventType === 'action.rejected' && e.payload.channel === 'teams' && e.payload.viaExternalUserId === 'teams-approver-1'));
  assert.ok(auditEntries.some((e) => e.eventType === 'approval.chat_refused' && e.payload.reason === 't3_console_only'));

  const verify = await app.inject({ method: 'GET', url: '/api/audit/verify', headers: authHeaders('auditor') });
  assert.equal(verify.json<{ ok: boolean }>().ok, true);
});
