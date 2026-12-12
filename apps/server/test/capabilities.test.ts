import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Action } from '@trimtab/core';
import { parsePolicy } from '@trimtab/policy';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createServices, type Services } from '../src/services/index.ts';
import { apiClient, useTestApp, fixedPolicy } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
let services: Services;
let caseId: string;

beforeEach(async () => {
  // The shipped default policy, with its agents section.
  services = createServices(context.pool, fixedPolicy(context.defaultPolicy));
  caseId = (await api.openCase()).id;
});

async function propose(agentId: string, type: string, target: Record<string, unknown>, payload: Record<string, unknown>): Promise<Action> {
  return services.actions.propose({ caseId, agentId, type, target: target as never, payload: payload as never, reason: 'Test.' });
}

test('each role may propose its own actions and nothing else', async () => {
  await api.registerAgent('clarifier');
  await api.registerAgent('release');
  const mail = await propose('clarifier', 'mail.send', { to: 'c@example.com' }, { subject: 'Hi', body: 'Question' });
  assert.equal(mail.status, 'queued');

  const merge = await propose('clarifier', 'pr.merge', { repo: 'app', pr: 1, base: 'main', headSha: 'a'.repeat(40) }, {});
  assert.equal(merge.status, 'rejected');
  assert.equal(merge.riskReason, 'Agent clarifier may not propose pr.merge.');
  assert.equal((await propose('release', 'pr.merge', { repo: 'app', pr: 1, base: 'main', headSha: 'a'.repeat(40) }, {})).status, 'queued');

  const evaluated = (await api.auditEntries()).filter((e) => e.eventType === 'action.evaluated' && e.subject.id === merge.id);
  assert.deepEqual(evaluated[0]?.payload.limitedBy, 'capability');
});

test('target constraints: the implementer pushes only to agent branches', async () => {
  await api.registerAgent('implementer');
  const own = await propose('implementer', 'git.push', { repo: 'fitness-app', branch: 'agent/fit-42' }, { commit: '3f9d1c2a7b8e4f6051d2c3b4a5968778899aabbc' });
  assert.equal(own.status, 'approved');
  const main = await propose('implementer', 'git.push', { repo: 'fitness-app', branch: 'main' }, { commit: '3f9d1c2a7b8e4f6051d2c3b4a5968778899aabbc' });
  assert.equal(main.status, 'rejected');
  assert.equal(main.riskReason, 'Agent implementer may propose git.push only for branch agent/*.');
});

test('an agent the policy does not list may propose nothing', async () => {
  await api.registerAgent('newcomer');
  const action = await propose('newcomer', 'mail.read', { mailbox: 'support', messageId: '1' }, {});
  assert.equal(action.status, 'rejected');
  assert.equal(action.riskReason, 'Agent newcomer has no capabilities in this policy.');
});

test('beyond its budget an action waits for a human instead of running on its own', async () => {
  const policy = parsePolicy(`
id: budget-test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: ticket.create, tier: T1, reason: Internal. }
budgets:
  - { match: ticket.create, max: 2, per: hour, reason: Two tickets per hour are plenty. }
`);
  const limited = createServices(context.pool, fixedPolicy(policy));
  await api.registerAgent('intake');
  const create = (i: number) =>
    limited.actions.propose({ caseId, agentId: 'intake', type: 'ticket.create', target: { board: 'b' }, payload: { title: `T${i}` }, reason: 'Test.' });

  assert.equal((await create(1)).status, 'approved');
  assert.equal((await create(2)).status, 'approved');
  const third = await create(3);
  assert.equal(third.status, 'queued');
  assert.match(third.riskReason ?? '', /^Budget exceeded: at most 2 ticket\.create per hour for each agent \(2 so far\)\./);
});

test('rejected proposals do not use up a budget', async () => {
  const policy = parsePolicy(`
id: budget-test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: ticket.create, tier: T1, reason: Internal. }
  - { match: payment.card.charge, tier: T3, decision: deny, reason: No spending. }
budgets:
  - { match: "**", max: 1, per: hour, reason: One per hour. }
`);
  const limited = createServices(context.pool, fixedPolicy(policy));
  await api.registerAgent('intake');
  const charge = await limited.actions.propose({
    caseId,
    agentId: 'intake',
    type: 'payment.card.charge',
    target: { provider: 'x' },
    payload: { amountEur: 1 },
    reason: 'Test.',
  });
  assert.equal(charge.status, 'rejected');
  const ticket = await limited.actions.propose({ caseId, agentId: 'intake', type: 'ticket.create', target: { board: 'b' }, payload: { title: 'T' }, reason: 'Test.' });
  assert.equal(ticket.status, 'approved');
});

test('over MCP an agent is offered only the tools its role may use', async () => {
  const app: FastifyInstance = buildApp({ pool: context.pool, policy: fixedPolicy(context.defaultPolicy), mcp: { executionWaitMs: 0 } });
  const address = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    const token = await api.registerAgent('implementer');
    const client = new Client({ name: 'trimtab-test', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', address), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
    const { tools } = await client.listTools();
    assert.deepEqual(
      tools.map((t) => t.name).sort(),
      ['action_status', 'case_actions', 'case_messages', 'case_pull_requests', 'git_push', 'issue_comment', 'open_case', 'pr_comment', 'pr_open', 'report_verification'],
    );
    assert.match(tools.find((t) => t.name === 'git_push')?.description ?? '', /You may use it only for branch agent\/\*\./);

    const refused = await client.callTool({ name: 'mail_send', arguments: { caseId, reason: 'x', target: { to: 'c@example.com' }, payload: { subject: 's', body: 'b' } } });
    assert.equal(refused.isError, true, 'a tool it was not offered does not exist for it');
    await client.close();
  } finally {
    await app.close();
  }
});

test('a rule for one agent and target rates that agent mail to that address, and is recorded by name', async () => {
  const policy = parsePolicy(`
id: scoped
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: mail.send, agent: clarifier, target: { to: "*@example.com" }, tier: T2, decision: allow, reason: Track record. }
  - { match: mail.send, tier: T2, reason: Reaches the customer. }
`);
  const scoped = createServices(context.pool, fixedPolicy(policy));
  await api.registerAgent('clarifier');
  await api.registerAgent('intake');
  const mail = (agentId: string, to: string) =>
    scoped.actions.propose({ caseId, agentId, type: 'mail.send', target: { to }, payload: { subject: 'Q', body: 'Which columns?' }, reason: 'Test.' });

  const own = await mail('clarifier', 'customer@example.com');
  assert.equal(own.status, 'approved');
  assert.equal((await mail('clarifier', 'boss@elsewhere.org')).status, 'queued');
  assert.equal((await mail('intake', 'customer@example.com')).status, 'queued');
  const evaluated = (await api.auditEntries()).find((entry) => entry.eventType === 'action.evaluated' && entry.subject.id === own.id);
  assert.equal(evaluated?.payload.rule, 'mail.send (agent clarifier, to *@example.com)');
});
