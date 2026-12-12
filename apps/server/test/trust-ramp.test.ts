import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { SERVER, type Action, type TrackRecordWithRamp } from '@trimtab/core';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createServices, StoredPolicy, type Services } from '../src/services/index.ts';
import { apiClient, sessionHeaders, useTestApp, type Who } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

/** Mail waits for a person; after three clean approvals in a row, the trust ramp proposes trusting it. */
const SOURCE = `id: ramp-test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - match: mail.send
    tier: T2
    reason: Reaches the customer.
  - match: ticket.close
    tier: T2
    reason: The customer sees it closed.
  - match: ticket.create
    tier: T2
    reason: Tickets wait here, so the undo test has something undoable that a person approves.
  - match: policy.change.undo
    tier: T3
    reason: Changes what every agent may do.
  - match: "**.undo"
    tier: T1
    reason: Undoes an internal action.
  - match: policy.change
    tier: T3
    reason: Changes what every agent may do.
trustRamp:
  - { match: mail.send, after: 3, reason: Follow-up questions are routine. }
  - { match: ticket.create, after: 3, reason: Tickets are internal. }
`;

let services: Services;
let app: FastifyInstance;
before(() => {
  services = createServices(context.pool, new StoredPolicy(context.pool));
  app = buildApp({ pool: context.pool, policy: new StoredPolicy(context.pool) });
});
after(() => app.close());

let caseId: string;
beforeEach(async () => {
  await services.policyVersions.fromFile(SOURCE, 'ramp-test.yaml', SERVER);
  await api.registerAgent('clarifier');
  await api.registerAgent('intake');
  caseId = (await api.openCase()).id;
});

let mails = 0;
const proposeMail = (agentId = 'clarifier'): Promise<Action> =>
  services.actions.propose({
    caseId,
    agentId,
    type: 'mail.send',
    target: { to: 'customer@example.com' },
    payload: { subject: 'A question', body: `Which columns do you need? (${++mails})` },
    reason: 'The request is unclear.',
  });

const as = (who: Who) => ({ headers: sessionHeaders(context.sessions[who as 'admin']) });
async function decide(action: Action, who: Who = 'approver', approve = true): Promise<void> {
  const res = await app.inject({ method: 'POST', url: `/api/actions/${action.id}/${approve ? 'approve' : 'reject'}`, payload: { revision: action.revision }, ...as(who) });
  assert.equal(res.statusCode, 200, res.body);
}
async function approveMails(count: number): Promise<Action[]> {
  const approved: Action[] = [];
  for (let i = 0; i < count; i++) {
    const mail = await proposeMail();
    await decide(mail);
    approved.push(mail);
  }
  return approved;
}

async function record(agentId = 'clarifier', type = 'mail.send'): Promise<TrackRecordWithRamp | undefined> {
  const res = await app.inject({ method: 'GET', url: `/api/agents/${agentId}/track-record`, ...as('auditor') });
  assert.equal(res.statusCode, 200, res.body);
  return res.json<TrackRecordWithRamp[]>().find((entry) => entry.type === type);
}

test('three clean approvals in a row bring a proposal; once a person approves it, the agent mail runs on its own', async () => {
  const approved = await approveMails(2);
  assert.equal((await record())?.ramp.proposal, null);
  approved.push(...(await approveMails(1)));

  const proposal = (await record())?.ramp.proposal;
  assert.ok(proposal, 'the third approval brought a proposal');
  assert.deepEqual([proposal.type, proposal.status, proposal.riskTier, proposal.requestedBy], ['policy.change', 'queued', 'T3', { type: 'system', id: 'trust-ramp' }]);
  assert.deepEqual(proposal.payload.trustRamp, { agent: 'clarifier', type: 'mail.send', evidence: approved.map((mail) => mail.id).reverse() });
  assert.match(proposal.reason, /^Let clarifier's mail.send run without approval: approved unchanged 3 times in a row\./);
  assert.match(String(proposal.payload.source), /- match: mail\.send\n {4}agent: clarifier\n {4}tier: T2\n {4}decision: allow\n/);

  // The ramp proposes; a person decides. Nobody asked for it, so any approver may approve it.
  await decide(proposal, 'admin');
  await services.execution.drain();
  assert.equal((await services.actions.get(proposal.id)).status, 'executed');

  const trusted = await proposeMail();
  assert.deepEqual([trusted.status, trusted.decision?.by.id], ['approved', 'policy-engine']);
  const evaluated = (await api.auditEntries()).find((entry) => entry.eventType === 'action.evaluated' && entry.subject.id === trusted.id);
  assert.equal(evaluated?.payload.rule, 'mail.send (agent clarifier)');
  assert.equal((await proposeMail('intake')).status, 'queued', 'other agents still wait');
});

test('an amendment, a rejection or an undo restarts the streak, and the track record counts each', async () => {
  await approveMails(2);
  const amended = await proposeMail();
  const amend = await app.inject({ method: 'POST', url: `/api/actions/${amended.id}/amend`, payload: { payload: { subject: 'Better', body: 'Clearer.' } }, ...as('approver') });
  assert.equal(amend.statusCode, 200, amend.body);
  await decide(amend.json<Action>());
  await approveMails(1);
  await decide(await proposeMail(), 'approver', false);
  await approveMails(1);
  const mail = await record();
  assert.deepEqual(
    mail && [mail.approvedUnchanged, mail.amended, mail.rejected, mail.streak.count, mail.ramp.after, mail.ramp.proposal],
    [4, 1, 1, 1, 3, null],
  );

  // A sent mail can't be undone; a simulated ticket can, so tickets show what an undo does.
  const tickets: Action[] = [];
  for (let i = 0; i < 2; i++) {
    const ticket = await services.actions.propose({ caseId, agentId: 'clarifier', type: 'ticket.create', target: { board: 'b' }, payload: { title: `T${i}` }, reason: 'Track it.' });
    await decide(ticket);
    tickets.push(ticket);
  }
  await services.execution.drain();
  const undo = await services.undo.undo(tickets[1]?.id ?? '', 'Not needed.', { type: 'human', id: 'approver' });
  await services.execution.drain();
  assert.equal((await services.actions.get(undo.id)).status, 'executed');
  const ticket = await record('clarifier', 'ticket.create');
  assert.deepEqual(ticket && [ticket.approvedUnchanged, ticket.undone, ticket.streak.count], [2, 1, 0]);
});

test('a proposal turned down comes back only after a new streak', async () => {
  await approveMails(3);
  const first = (await record())?.ramp.proposal;
  assert.ok(first);
  await decide(first, 'admin', false);

  await approveMails(2);
  assert.equal((await record())?.ramp.proposal?.id, first.id, 'two approvals since are not enough');
  await approveMails(1);
  const second = (await record())?.ramp.proposal;
  assert.notEqual(second?.id, first.id);
  assert.equal(second?.status, 'queued');
});

test('types without a trust ramp entry earn nothing, however often they are approved', async () => {
  for (let i = 0; i < 4; i++) {
    const close = await services.actions.propose({
      caseId,
      agentId: 'clarifier',
      type: 'ticket.close',
      target: { board: 'b', ticket: `T-${i}` },
      payload: {},
      reason: 'Done.',
    });
    await decide(close);
  }
  const entry = await record('clarifier', 'ticket.close');
  assert.deepEqual(entry && [entry.streak.count, entry.ramp.after, entry.ramp.proposal], [4, null, null]);
});
