import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import type { Action, AuditEntry } from '@trimtab/core';
import { createPool, createUser, migrate, recordLoginSuccess, type Pool } from '@trimtab/db';
import { resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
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

test('queued T2 actions deliver Slack & Teams cards and signed callbacks decide them with verified user mapping and audit trail', async () => {
  // Link Slack and Teams IDs to approver, and Slack ID to auditor.
  const linkApprover = await app.inject({
    method: 'POST',
    url: '/api/users/approver/contact',
    headers: authHeaders('admin'),
    payload: { email: 'approver@example.test', notifyByEmail: false, slackUserId: 'U_APPROVER', teamsUserId: 'teams-approver-1' },
  });
  assert.equal(linkApprover.statusCode, 200, linkApprover.body);
  const linkAuditor = await app.inject({
    method: 'POST',
    url: '/api/users/auditor/contact',
    headers: authHeaders('admin'),
    payload: { email: 'auditor@example.test', notifyByEmail: false, slackUserId: 'U_AUDITOR' },
  });
  assert.equal(linkAuditor.statusCode, 200, linkAuditor.body);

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
