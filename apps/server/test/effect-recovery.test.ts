import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { ConnectorCatalog, type Connector } from '@trimtab/connectors';
import { claimNextAction, claimNextQueuedRun, completeAction, createRun, Installation } from '@trimtab/db';
import { ageExecution, makeFollowupsDue, simulateArtifactOutage, tablesWithText, testDatabaseUrl } from '@trimtab/db/testing';
import { createServices, DEFAULT_EXECUTION_OPTIONS, DEFAULT_NOTIFICATION_OPTIONS } from '../src/services/index.ts';
import { apiClient, fixedPolicy, TEST_SETUP, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

function remote(execute: Connector['execute'], reconcile?: Connector['reconcile']) {
  const connector: Connector = {
    id: 'fixture', describe: () => ({ real: true, name: 'Local fixture', details: [] }),
    actionTypes: [{ type: 'mail.send', description: 'Delivery', target: { type: 'object' }, payload: { type: 'object' } }],
    execute, reconcile,
  };
  return new ConnectorCatalog([connector]);
}

async function approved() {
  const token = await api.registerAgent('writer');
  const item = await api.openCase();
  const action = await api.propose(token, item.id);
  const response = await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/approve', payload: { revision: action.revision } });
  assert.equal(response.statusCode, 200);
  return action;
}

test('a second server exits before it can interrupt a running job', async () => {
  const owner = new Installation(testDatabaseUrl());
  try {
    await owner.acquireOwnership(assert.fail);
    await api.registerAgent('writer');
    const item = await api.openCase();
    const run = await createRun(context.pool, { caseId: item.id, agentId: 'writer', task: 'In progress',
      workspace: null, startedBy: TEST_SETUP, runtime: 'claude-code', model: null });
    await claimNextQueuedRun(context.pool, { hash: 'a'.repeat(64), expiresAt: new Date(Date.now() + 60_000) });
    const before = await api.auditEntries();
    await assert.rejects(promisify(execFile)(process.execPath, ['apps/server/src/server.ts'], {
      windowsHide: true, timeout: 15_000, env: { SystemRoot: process.env.SystemRoot, DATABASE_URL: testDatabaseUrl() },
    }), /Another server already owns this installation/);
    assert.equal((await context.services.runs.get(run.id)).status, 'running');
    assert.deepEqual(await api.auditEntries(), before);
  } finally {
    await owner.end();
  }
});

test('a lost provider reply checks the same attempt and records the receipt without delivering twice', async () => {
  const action = await approved();
  const calls: string[] = [];
  const catalog = remote(async a => {
    calls.push('write ' + a.execution?.attemptId);
    throw new Error('Reply lost after acceptance');
  }, async a => {
    calls.push('check ' + a.execution?.attemptId);
    return { summary: 'Receipt found' };
  });
  const worker = createServices(context.pool, fixedPolicy(context.policy), { catalog });
  const recovered = await worker.execution.runOnce();
  assert.equal(recovered?.status, 'executed');
  assert.equal(recovered.execution?.attempts, 1);
  assert.deepEqual(calls, ['write ' + action.id + ':1', 'check ' + action.id + ':1']);
  assert.equal(await worker.execution.drain(), 0);
  const records = (await api.auditEntries()).filter(e => e.eventType === 'action.executing' || e.eventType === 'action.executed');
  assert.equal(records.length, 2);
  assert.ok(records.every(e => e.payload.effectId === action.id && e.payload.attemptId === action.id + ':1'));
  assert.equal(records.at(-1)?.payload.reconciled, true);
  assert.equal((await api.verify()).ok, true);
});

test('a missing receipt stays visible until one administrator records evidence for the exact failed attempt', async () => {
  const action = await approved();
  await claimNextAction(context.pool, 300);
  await ageExecution(context.pool, action.id);
  const interrupted = await context.services.actions.get(action.id);
  const catalog = remote(async () => assert.fail('must never resubmit'), async () => null);
  const services = createServices(context.pool, fixedPolicy(context.policy), { catalog });
  const failed = await services.execution.runOnce();
  assert.equal(failed?.execution?.reconciliation, 'required');
  assert.equal(failed.execution.startedAt, interrupted.execution?.startedAt);
  assert.equal((await services.execution.metrics()).uncertain, 1);
  const url = '/api/actions/' + action.id + '/reconcile';
  const payload = { attemptId: action.id + ':1', outcome: 'observed', note: 'Checked receipt 42' };
  for (const role of ['auditor', 'approver'] as const) {
    assert.equal((await api.inject({ method: 'POST', url, payload }, role)).statusCode, 403);
  }
  for (const extra of [{ note: ' ' }, { note: 'password=OPAQUE_FIXTURE' }, { outcome: 'resend' }]) {
    assert.equal((await api.inject({ method: 'POST', url, payload: { ...payload, ...extra } })).statusCode, 400);
  }
  const wrong = await api.inject({ method: 'POST', url, payload: { ...payload, attemptId: action.id + ':2' } });
  assert.equal(wrong.statusCode, 409);
  const results = await Promise.all([1, 2].map(() => api.inject({ method: 'POST', url, payload })));
  assert.deepEqual(results.map(r => r.statusCode).sort(), [200, 409]);
  const current = await services.actions.get(action.id);
  assert.equal(current.execution?.reconciliation, 'observed');
  assert.equal(current.status, 'failed');
  assert.equal(await services.execution.drain(), 0);
  assert.equal((await services.execution.metrics()).uncertain, 0);
  const log = (await api.auditEntries()).filter(e => e.eventType === 'action.reconciled');
  assert.equal(log.length, 1);
  assert.deepEqual(log[0]?.actor, { type: 'human', id: 'admin' });
  assert.equal(log[0]?.payload.note, payload.note);
  assert.equal(log[0]?.policyVersion, action.policyVersion);
  assert.equal((await api.verify()).ok, true);
});

test('a second approved copy cannot repeat an unresolved effect in the same case', async () => {
  const action = await approved();
  const duplicate = await context.services.actions.propose({ caseId: action.caseId, agentId: action.agentId, type: action.type,
    target: action.target, payload: action.payload, reason: 'Follow up' });
  await context.services.actions.decide(duplicate.id, { revision: duplicate.revision, approve: true, by: { type: 'human', id: 'approver' } });
  let calls = 0;
  const catalog = remote(async () => {
    calls++;
    throw new Error('Connection lost');
  });
  const services = createServices(context.pool, fixedPolicy(context.policy), { catalog });
  await services.execution.drain();
  assert.equal(calls, 1);
  assert.equal((await services.execution.metrics()).uncertain, 1);
  const blocked = await services.actions.get(duplicate.id);
  assert.equal(blocked.status, 'failed');
  assert.match(blocked.execution?.error ?? '', /unconfirmed/);
  assert.equal(blocked.execution?.reconciliation, null);
});

test('a different connector cannot claim a receipt for the original provider', async () => {
  const action = await approved();
  await claimNextAction(context.pool, 300, [], [], new Map([['mail.send', 'former-provider']]));
  await ageExecution(context.pool, action.id);
  let calls = 0;
  const probe = async () => {
    calls++;
    return { summary: 'Different provider' };
  };
  const services = createServices(context.pool, fixedPolicy(context.policy), { catalog: remote(probe, probe) });
  const failed = await services.execution.runOnce();
  assert.equal(calls, 0);
  assert.equal(failed?.execution?.connectorId, 'former-provider');
  assert.equal(failed?.execution?.reconciliation, 'required');
  assert.equal(failed.execution.attempts, 1);
});

test('a restart between recording success and indexing preserves the artifact job and never repeats delivery', async () => {
  const failures: unknown[] = [];
  const action = await approved();
  await claimNextAction(context.pool, 300);
  await completeAction(context.pool, action.id, { summary: 'Accepted', ticketUrl: 'https://example.test/tickets/42' }, 'real');
  const worker = createServices(context.pool, fixedPolicy(context.policy), {
    execution: { ...DEFAULT_EXECUTION_OPTIONS, onError: error => failures.push(error) },
    catalog: remote(async () => assert.fail('delivery already committed')),
  });
  await simulateArtifactOutage(context.pool, true);
  try {
    await worker.execution.retryFollowups();
    assert.equal((await worker.execution.metrics()).failedArtifacts, 1);
  } finally {
    await simulateArtifactOutage(context.pool, false);
  }
  await makeFollowupsDue(context.pool);
  await Promise.all([worker.execution.retryFollowups(), worker.execution.retryFollowups()]);
  assert.equal((await worker.execution.metrics()).failedArtifacts, 0);
  assert.equal(failures.length, 1);
  assert.equal(await worker.execution.drain(), 0);
  const entries = await api.auditEntries();
  assert.equal(entries.filter(e => e.eventType === 'followup.recovered').length, 1);
  assert.equal(entries.filter(e => e.eventType === 'action.executed').length, 1);
  assert.equal((await api.verify()).ok, true);
});

test('a failed Slack notice does not block Teams and a replacement worker retries only Slack', async t => {
  const failures: unknown[] = [];
  const calls: string[] = [];
  const server = createServer((request, response) => {
    request.resume();
    calls.push(request.url ?? '');
    response.statusCode = request.url === '/slack-private' && calls.filter(url => url === '/slack-private').length === 1 ? 503 : 200;
    response.end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const base = 'http://127.0.0.1:' + address.port;
  const build = () => createServices(context.pool, fixedPolicy(context.policy), {
    chat: {
      slack: { webhookUrl: base + '/slack-private', signingSecret: null },
      teams: { webhookUrl: base + '/teams-private', signingSecret: null }, onError: error => failures.push(error),
    },
  });
  const worker = build();
  await api.registerAgent('writer');
  const item = await api.openCase();
  const action = await worker.actions.propose({ caseId: item.id, agentId: 'writer', type: 'mail.send', target: { to: 'test@example.test' },
    payload: { subject: 'Progress', body: 'Ready' }, reason: 'Provide update' });
  await worker.chatApprovals.settled();
  assert.deepEqual(calls.slice().sort(), ['/slack-private', '/teams-private']);
  assert.equal((await worker.execution.metrics()).failedNotices, 1);
  await makeFollowupsDue(context.pool);
  const replacement = build();
  await Promise.all([worker.execution.retryFollowups(), replacement.execution.retryFollowups()]);
  assert.deepEqual(calls.slice().sort(), ['/slack-private', '/slack-private', '/teams-private']);
  assert.equal((await replacement.actions.get(action.id)).status, 'queued');
  assert.deepEqual(await tablesWithText(context.pool, ['slack-private', 'teams-private']), []);
  assert.equal((await replacement.execution.metrics()).failedNotices, 0);
  assert.equal(failures.length, 1);
});

test('a pull request notice retries for the failed recipient alone and uses the original message ID', async () => {
  const failures: unknown[] = [];
  const action = await approved();
  const sends: string[] = [];
  let executions = 0;
  const catalog = remote(async (_action, ctx) => {
    executions++;
    await ctx.recordPullRequest({ repo: 'team/alpha', number: 42, url: 'https://github.com/team/alpha/pull/42',
      head: 'agent/branch', base: 'main', draft: true });
    return { summary: 'Opened a draft' };
  });
  const services = createServices(context.pool, fixedPolicy(context.policy), {
    catalog, notifications: { ...DEFAULT_NOTIFICATION_OPTIONS, onError: error => failures.push(error), mailer: {
      from: { name: 'Test', address: 'test@example.test' }, close: () => {},
      send: async mail => {
        sends.push(mail.to + ' ' + mail.messageId);
        assert.match(mail.subject, /Draft pull request/);
        if (sends.length === 1) throw new Error('mail unavailable');
      },
    } },
  });
  for (const user of ['admin', 'approver']) {
    await services.users.setContact(user, { email: user + '@example.test', notifyByEmail: true }, TEST_SETUP);
  }
  await services.execution.drain();
  await services.approvals.settled();
  assert.equal(sends.length, 2);
  assert.equal((await services.execution.metrics()).failedNotices, 1);
  await makeFollowupsDue(context.pool);
  await services.execution.retryFollowups();
  assert.equal(sends.length, 3);
  assert.equal(sends[2], sends[0]);
  assert.equal(executions, 1);
  assert.equal((await services.actions.get(action.id)).status, 'executed');
  assert.equal((await services.execution.metrics()).failedNotices, 0);
  assert.equal(failures.length, 1);
});
