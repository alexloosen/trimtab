import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { evidenceHash, type Action } from '@trimtab/core';
import { parsePolicy } from '@trimtab/policy';
import { createServices } from '../src/services/index.ts';
import { apiClient, useTestApp, fixedPolicy } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const APPROVER = { type: 'human', id: 'approver' } as const;
let token: string;
let caseId: string;

beforeEach(async () => {
  token = await api.registerAgent('clarifier');
  caseId = (await api.openCase()).id;
});

function amend(id: string, body: Record<string, unknown>, who: 'approver' | 'auditor' | 'admin' = 'approver') {
  return api.inject({ method: 'POST', url: `/api/actions/${id}/amend`, payload: body }, who);
}

test('an approver fixes a mail draft before approving it; both versions are on record', async () => {
  const proposed = await api.propose(token, caseId);
  const fixedPayload = { subject: 'A question about your request', body: 'Which period and which columns do you need?' };

  const res = await amend(proposed.id, { payload: fixedPayload, comment: '  Also ask about the period.  ' });
  assert.equal(res.statusCode, 200, res.body);
  const amended = res.json<Action>();
  assert.equal(amended.status, 'queued', 'amending is not approving');
  assert.deepEqual(amended.payload, fixedPayload);
  assert.deepEqual(amended.amendment?.by, APPROVER);
  assert.equal(amended.amendment?.comment, 'Also ask about the period.');
  assert.deepEqual(amended.amendment?.original, { target: proposed.target, payload: proposed.payload });

  const entry = (await api.auditEntries()).at(-1);
  assert.equal(entry?.eventType, 'action.amended');
  assert.deepEqual(entry?.actor, APPROVER);
  assert.equal(entry?.payload.beforeSha256, evidenceHash({ target: proposed.target, payload: proposed.payload }));
  assert.equal(entry?.payload.afterSha256, evidenceHash({ target: proposed.target, payload: fixedPayload }));
  assert.ok(!JSON.stringify(entry).includes(fixedPayload.body));

  await api.inject({ method: 'POST', url: `/api/actions/${proposed.id}/approve`, payload: { revision: 2 } }, 'approver');
  await context.services.execution.drain();
  const executed = (await api.inject({ method: 'GET', url: `/api/actions/${proposed.id}` }, 'auditor')).json<Action>();
  assert.equal(executed.status, 'executed');
  assert.equal(executed.execution?.result?.summary, 'Mail to customer@example.com: A question about your request');
  assert.equal((await api.verify()).ok, true);
});

test('a second amendment keeps the agent\'s original version', async () => {
  const proposed = await api.propose(token, caseId);
  await amend(proposed.id, { payload: { subject: 'First fix', body: 'One' } });
  const second = (await amend(proposed.id, { payload: { subject: 'Second fix', body: 'Two' } })).json<Action>();
  assert.equal(second.payload.subject, 'Second fix');
  assert.deepEqual(second.amendment?.original.payload, proposed.payload);
});

test('the amended version must fit the action type\'s schema', async () => {
  const proposed = await api.propose(token, caseId);
  const res = await amend(proposed.id, { target: { to: 'not-an-address' } });
  assert.equal(res.statusCode, 400);
  assert.match(res.json<{ error: string }>().error, /target\.to must match pattern/);
  assert.equal((await amend(proposed.id, { payload: proposed.payload })).statusCode, 400, 'no change is no amendment');
});

test('an amendment the policy would refuse is refused, and a stricter rating sticks', async () => {
  const policy = parsePolicy(`
id: amend-test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: git.push, tier: T2, reason: Pushes wait in this test. }
agents:
  implementer:
    may:
      - git.push: { branch: "agent/*" }
`);
  const services = createServices(context.pool, fixedPolicy(policy));
  await api.registerAgent('implementer');
  const push = await services.actions.propose({
    caseId,
    agentId: 'implementer',
    type: 'git.push',
    target: { repo: 'app', branch: 'agent/fix' },
    payload: { commit: '3f9d1c2a7b8e4f6051d2c3b4a5968778899aabbc' },
    reason: 'Test.',
  });
  assert.equal(push.status, 'queued');
  await assert.rejects(
    services.actions.amend(push.id, { target: { repo: 'app', branch: 'main' }, by: APPROVER }),
    (error: Error) => error.name === 'PermissionError' && /policy would refuse the amended action: Agent implementer may propose git\.push only for branch agent\/\*/.test(error.message),
  );

  // Raising the stakes: the rating of the amended version applies if it is stricter.
  await context.pool.query(`UPDATE actions SET risk_tier = 'T1' WHERE id = $1`, [push.id]);
  const amended = await services.actions.amend(push.id, { payload: { commit: '0000000000000000000000000000000000000abc' }, by: APPROVER });
  assert.equal(amended.riskTier, 'T2');
});

test('only queued actions can be amended, and only by approvers', async () => {
  const proposed = await api.propose(token, caseId);
  assert.equal((await amend(proposed.id, { payload: { subject: 'x', body: 'y' } }, 'auditor')).statusCode, 403);
  assert.equal((await amend(proposed.id, { payload: { subject: 'x', body: 'y' } }, 'admin')).statusCode, 200);

  await api.inject({ method: 'POST', url: `/api/actions/${proposed.id}/reject`, payload: { revision: 2 } }, 'approver');
  assert.equal((await amend(proposed.id, { payload: { subject: 'z', body: 'z' } })).statusCode, 409);
  assert.equal((await amend(proposed.id, {})).statusCode, 400, 'an empty amendment is malformed');
});

test('the agent learns about the amendment through action_status', async () => {
  const address = await context.app.listen({ host: '127.0.0.1', port: 0 });
  const client = new Client({ name: 'trimtab-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', address), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  try {
    const proposed = await api.propose(token, caseId);
    await amend(proposed.id, { payload: { subject: 'Better subject', body: 'Better text' }, comment: 'Friendlier.' });
    const status = (await client.callTool({ name: 'action_status', arguments: { actionId: proposed.id } })) as CallToolResult;
    const text = status.content[0]?.type === 'text' ? status.content[0].text : '';
    assert.match(text, /approver changed it before deciding \(“Friendlier\.”\)/);
    const amendment = (status.structuredContent as { amendment: { proposed: { payload: unknown }; amended: { payload: unknown } } }).amendment;
    assert.deepEqual(amendment.proposed.payload, proposed.payload);
    assert.deepEqual(amendment.amended.payload, { subject: 'Better subject', body: 'Better text' });
  } finally {
    await client.close();
  }
});
