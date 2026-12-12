import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Action, OutboxEntry } from '@trimtab/core';
import { apiClient, TEST_SETUP, useTestApp, fixedPolicy } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
let url: URL | undefined;
let token: string;

beforeEach(async () => {
  // Listen on first use: the shared app only exists once useTestApp's own hooks have run.
  url ??= new URL('/mcp', await context.app.listen({ host: '127.0.0.1', port: 0 }));
  token = await api.registerAgent('clarifier');
});

function mcpUrl(): URL {
  if (!url) throw new Error('The test app is not listening yet');
  return url;
}

/** A real MCP client over HTTP, as Claude Code or the Agent SDK would connect. */
async function connect(bearer: string = token): Promise<Client> {
  const client = new Client({ name: 'trimtab-test', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(mcpUrl(), { requestInit: { headers: { authorization: `Bearer ${bearer}` } } }));
  return client;
}

async function call(client: Client, name: string, args: Record<string, unknown>): Promise<CallToolResult & { text: string }> {
  const result = (await client.callTool({ name, arguments: args })) as CallToolResult;
  const first = result.content[0];
  return { ...result, text: first?.type === 'text' ? first.text : '' };
}

const MAIL = {
  target: { to: 'customer@example.com' },
  payload: { subject: 'A question about your request', body: 'Which columns do you need?' },
  reason: 'The request does not say which data should be exported.',
};

test('the tools are generated from the catalog, with the policy in their description', async () => {
  const client = await connect();
  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name);
  for (const name of ['open_case', 'action_status', 'case_actions', 'mail_send', 'ticket_create', 'pr_merge']) assert.ok(names.includes(name), name);

  const mailSend = tools.find((t) => t.name === 'mail_send')!;
  assert.match(mailSend.description ?? '', /Policy: T2, waits for a human to approve it/);
  assert.deepEqual(mailSend.inputSchema.required, ['caseId', 'reason', 'target', 'payload']);
  assert.match(tools.find((t) => t.name === 'payment_card_charge')?.description ?? '', /refused by the current policy/);
  await client.close();
});

test('open_case with a reference the agent used before returns that case', async () => {
  const client = await connect();
  const args = { title: 'Dash ability', externalRef: 'clickup:86c1abcd', url: 'https://app.clickup.com/t/86c1abcd' };
  const first = await call(client, 'open_case', args);
  const again = await call(client, 'open_case', args);
  assert.deepEqual(again.structuredContent, { caseId: (first.structuredContent as { caseId: string }).caseId, created: false });
  assert.match(again.text, /already stands for this/);
  const refused = await call(client, 'open_case', { title: 'Sneaky', url: 'javascript:alert(1)' });
  assert.equal(refused.isError, true);
});

test('an agent opens a case, sends a mail that waits for approval, and sees it executed afterwards', async () => {
  const client = await connect();
  const opened = await call(client, 'open_case', { title: 'Customer wants a CSV export', source: 'mail' });
  const caseId = (opened.structuredContent as { caseId: string }).caseId;

  const proposed = await call(client, 'mail_send', { caseId, ...MAIL });
  assert.equal(proposed.isError, false);
  assert.match(proposed.text, /Waiting for a human to approve it \(T2/);
  const actionId = (proposed.structuredContent as { id: string }).id;
  assert.equal(await context.services.execution.drain(), 0, 'nothing runs before approval');

  await api.inject({ method: 'POST', url: `/api/actions/${actionId}/approve`, payload: { revision: 1, comment: 'Fine' } }, 'approver');
  await context.services.execution.drain();

  const status = await call(client, 'action_status', { actionId });
  assert.match(status.text, /^Executed: Mail to customer@example\.com: A question about your request/);
  assert.equal((status.structuredContent as { decidedBy: string }).decidedBy, 'human:approver');

  const outbox = (await api.inject({ method: 'GET', url: '/api/outbox' }, 'auditor')).json<OutboxEntry[]>();
  assert.deepEqual(outbox.map((e) => e.actionId), [actionId]);

  const entries = (await api.auditEntries()).filter((e) => e.caseId === caseId);
  assert.deepEqual(
    entries.map((e) => [e.eventType, `${e.actor.type}:${e.actor.id}`]),
    [
      ['case.opened', 'agent:clarifier'],
      ['action.proposed', 'agent:clarifier'],
      ['action.evaluated', 'system:policy-engine'],
      ['action.approved', 'human:approver'],
      ['action.executing', 'system:executor'],
      ['action.executed', 'system:executor'],
    ],
  );
  await client.close();
});

test('actions the policy allows report their result in the same call when the executor is quick', async () => {
  const { buildApp } = await import('../src/app.ts');
  const app = buildApp({ pool: context.pool, policy: fixedPolicy(context.policy), runBackgroundJobs: true, mcp: { executionWaitMs: 5000 } });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    const client = new Client({ name: 'trimtab-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', address), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    const caseId = ((await call(client, 'open_case', { title: 'Quick' })).structuredContent as { caseId: string }).caseId;
    const created = await call(client, 'ticket_create', {
      caseId,
      reason: 'Track the request.',
      target: { board: 'fitness-app' },
      payload: { title: 'Export workouts as CSV' },
    });
    assert.equal(created.text, `Executed: Ticket on fitness-app: Export workouts as CSV (simulated: nothing left Trimtab) (action ${(created.structuredContent as { id: string }).id}).`);
    await client.close();
  } finally {
    await app.close();
  }
});

test('refusals and mistakes come back as tool errors the agent can read', async () => {
  const client = await connect();
  const caseId = ((await call(client, 'open_case', { title: 'Upgrade' })).structuredContent as { caseId: string }).caseId;

  const payment = await call(client, 'payment_card_charge', { caseId, reason: 'Upgrade', target: { provider: 'stripe' }, payload: { amountEur: 49 } });
  assert.equal(payment.isError, true);
  assert.match(payment.text, /^Rejected by the policy: Agents must not spend money/);

  const malformed = await call(client, 'mail_send', { caseId, ...MAIL, target: { to: 'nobody' } });
  assert.equal(malformed.isError, true);
  assert.match(malformed.text, /target\.to must match pattern/);

  const unknownCase = await call(client, 'mail_send', { ...MAIL, caseId: '00000000-0000-4000-8000-000000000000' });
  assert.equal(unknownCase.isError, true);
  assert.match(unknownCase.text, /Case .* not found/);
  await client.close();
});

test('agents only see the status of their own actions', async () => {
  const otherToken = await api.registerAgent('intake');
  const other = await connect(otherToken);
  const caseId = ((await call(other, 'open_case', { title: 'Theirs' })).structuredContent as { caseId: string }).caseId;
  const theirs = await call(other, 'mail_send', { caseId, ...MAIL });
  const actionId = (theirs.structuredContent as { id: string }).id;

  const client = await connect();
  const peek = await call(client, 'action_status', { actionId });
  assert.equal(peek.isError, true);
  assert.match(peek.text, /not found/);

  const overview = await call(client, 'case_actions', { caseId });
  assert.match(overview.text, /mail\.send by intake: queued \(T2\)/, 'the case overview shows everyone, without details');
  await client.close();
  await other.close();
});

test('case_actions exposes approved plans and decision comments so downstream agents can read them', async () => {
  const plannerToken = await api.registerAgent('planner');
  const planner = await connect(plannerToken);
  const caseId = ((await call(planner, 'open_case', { title: 'Dash immunity' })).structuredContent as { caseId: string }).caseId;
  const proposed = await call(planner, 'plan_propose', {
    caseId,
    reason: 'Implementation plan for dash immunity.',
    target: { case: 'TT-1' },
    payload: {
      summary: 'Grant immunity during dash movement frames.',
      plan: '1. Toggle isDashImmune in DashController.\n2. Guard TakeDamage.',
      plannedPaths: ['src/DashController.ts', 'src/PlayerHealth.ts'],
      tasks: ['Add isDashImmune flag', 'Guard TakeDamage'],
      acceptanceCriteria: ['Player ignores damage while dashing.', 'Immunity clears on cancel.'],
      assumptions: ['Kill zones bypass standard damage.'],
      outOfScope: ['Visual invulnerability shader.'],
      guidelineChecks: [{ guideline: 'Keep combat logic pure', status: 'pass', note: 'No I/O in DashController' }],
    },
  });
  const actionId = (proposed.structuredContent as { id: string }).id;
  await context.services.actions.decide(actionId, { revision: 1,
    approve: true,
    by: { type: 'human', id: 'approver' },
    comment: 'Looks good, keep kill zones lethal.',
  });

  const implementerToken = await api.registerAgent('implementer');
  const implementer = await connect(implementerToken);
  const overview = await call(implementer, 'case_actions', { caseId });
  assert.match(overview.text, /plan\.propose by planner: approved \(T2\)/);
  assert.match(overview.text, /Grant immunity during dash movement frames\./);
  assert.match(overview.text, /Planned paths: src\/DashController\.ts, src\/PlayerHealth\.ts/);
  assert.match(overview.text, /1\. Add isDashImmune flag/);
  assert.match(overview.text, /Toggle isDashImmune in DashController\./);
  assert.match(overview.text, /1\. Player ignores damage while dashing\./);
  assert.match(overview.text, /Assumptions:\n {2}- Kill zones bypass standard damage\./);
  assert.match(overview.text, /Out of scope:\n {2}- Visual invulnerability shader\./);
  assert.match(overview.text, /\[pass\] Keep combat logic pure — No I\/O in DashController/);
  assert.match(overview.text, /Looks good, keep kill zones lethal\./);
  const actions = (overview.structuredContent as { actions: { payload: { summary: string } }[] }).actions;
  assert.equal(actions[0]?.payload.summary, 'Grant immunity during dash movement frames.');
  await implementer.close();
  await planner.close();
});

test('without a valid token there is no MCP at all; a paused agent is cut off at once', async () => {
  await assert.rejects(connect('tt_not-a-real-token'), /401|Unauthorized|Invalid agent token/);

  const client = await connect();
  await context.services.switches.pauseAgent('clarifier', 'Test.', TEST_SETUP);
  await assert.rejects(client.listTools(), /403|paused/);
  await context.services.switches.resumeAgent('clarifier', TEST_SETUP);
  assert.ok((await client.listTools()).tools.length > 0);
  await client.close();

  const get = await fetch(mcpUrl(), { headers: { authorization: `Bearer ${token}` } });
  assert.equal(get.status, 405);
});

test('a human session cannot use the MCP endpoint', async () => {
  const res = await fetch(mcpUrl(), {
    method: 'POST',
    headers: { cookie: `trimtab_session=${context.sessions.admin}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(res.status, 401);
  const action: Action[] = (await api.inject({ method: 'GET', url: '/api/actions' }, 'auditor')).json();
  assert.equal(action.length, 0);
});
