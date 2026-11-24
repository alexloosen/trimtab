import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate, isGranted, matchesValue, parsePolicy, PolicyError, type Usage } from '../src/index.ts';

const POLICY = `
id: test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: "**.read", tier: T0, reason: Read-only. }
  - { match: git.push, tier: T1, reason: Own branches only. }
  - { match: mail.send, tier: T2, reason: Leaves the house. }
agents:
  clarifier:
    may: [mail.send, "**.read"]
  implementer:
    may:
      - git.push: { branch: "agent/*" }
      - git.push: { branch: "release/*", repo: tools }
budgets:
  - { match: mail.send, max: 2, per: hour, reason: A burst of mails is suspicious. }
  - { match: "**", max: 5, per: day, onExceed: deny, reason: Daily ceiling. }
`;

const policy = parsePolicy(POLICY);
const none: Usage = { hour: {}, day: {} };

test('target patterns: * matches any characters, the rest literally', () => {
  assert.ok(matchesValue('agent/*', 'agent/fit-42-dark-mode'));
  assert.ok(!matchesValue('agent/*', 'main'));
  assert.ok(!matchesValue('agent/*', 'xagent/1'));
  assert.ok(matchesValue('a.b', 'a.b'));
  assert.ok(!matchesValue('a.b', 'axb'), 'dots are literal');
  assert.ok(matchesValue('17', 17), 'numbers compare as text');
  assert.ok(!matchesValue('*', undefined), 'a missing field never matches');
});

test('an agent proposes what it is granted; the rule still decides the tier', () => {
  const result = evaluate(policy, { type: 'mail.send', agentId: 'clarifier', target: { to: 'x@example.com' } }, none);
  assert.deepEqual([result.tier, result.decision, result.limitedBy], ['T2', 'queue', null]);
  assert.equal(evaluate(policy, { type: 'mail.read', agentId: 'clarifier' }, none).decision, 'allow');
});

test('anything not granted is denied, with the reason', () => {
  const wrongType = evaluate(policy, { type: 'git.push', agentId: 'clarifier', target: { branch: 'agent/x' } }, none);
  assert.deepEqual([wrongType.decision, wrongType.limitedBy, wrongType.tier], ['deny', 'capability', 'T1']);
  assert.equal(wrongType.reason, 'Agent clarifier may not propose git.push.');

  const unknownAgent = evaluate(policy, { type: 'mail.read', agentId: 'stranger' }, none);
  assert.equal(unknownAgent.reason, 'Agent stranger has no capabilities in this policy.');
});

test('target constraints: any matching capability is enough; all its fields must match', () => {
  const push = (target: Record<string, unknown>) => evaluate(policy, { type: 'git.push', agentId: 'implementer', target }, none);
  assert.equal(push({ repo: 'app', branch: 'agent/fit-42' }).decision, 'allow');
  assert.equal(push({ repo: 'tools', branch: 'release/1.2' }).decision, 'allow');
  const release = push({ repo: 'app', branch: 'release/1.2' });
  assert.equal(release.decision, 'deny');
  assert.equal(release.reason, 'Agent implementer may propose git.push only for branch agent/* or branch release/*, repo tools.');
  assert.equal(push({ repo: 'app', branch: 'main' }).decision, 'deny');
});

test('without an agents section, every agent may propose everything', () => {
  const open = parsePolicy(POLICY.replace(/agents:[\s\S]*?budgets:/, 'budgets:'));
  assert.equal(open.agents, null);
  assert.equal(evaluate(open, { type: 'git.push', agentId: 'anyone', target: { branch: 'main' } }, none).decision, 'allow');
  assert.ok(isGranted(open, 'anyone', 'payment.charge'));
});

test('isGranted ignores targets and budgets, for offering tools', () => {
  assert.ok(isGranted(policy, 'implementer', 'git.push'));
  assert.ok(!isGranted(policy, 'implementer', 'mail.send'));
  assert.ok(!isGranted(policy, 'stranger', 'mail.read'));
});

test('beyond a budget the action is queued, never loosened', () => {
  const usage: Usage = { hour: { 'mail.send': 2 }, day: { 'mail.send': 2 } };
  const queued = evaluate(policy, { type: 'mail.send', agentId: 'clarifier', target: {} }, usage);
  assert.deepEqual([queued.decision, queued.limitedBy], ['queue', null], 'already queued by its tier: the budget changes nothing');

  const read = evaluate(policy, { type: 'mail.read', agentId: 'clarifier' }, { hour: {}, day: { 'mail.read': 3, 'mail.send': 2 } });
  assert.deepEqual([read.decision, read.limitedBy], ['deny', 'budget'], 'the daily ceiling counts every type');
  assert.match(read.reason, /^Budget exceeded: at most 5 \*\* per day for each agent \(5 so far\)\. Daily ceiling\.$/);
});

test('the strictest exceeded budget wins whatever the order', () => {
  const reordered = parsePolicy(`${POLICY.replace(/budgets:[\s\S]*$/, '')}budgets:
  - { match: "**", max: 1, per: hour, reason: Queue first. }
  - { match: "**", max: 1, per: hour, onExceed: deny, reason: Then deny. }
`);
  const result = evaluate(reordered, { type: 'mail.read', agentId: 'clarifier' }, { hour: { 'mail.read': 1 }, day: {} });
  assert.deepEqual([result.decision, result.limitedBy], ['deny', 'budget']);
  assert.match(result.reason, /Then deny/);
});

test('a capability refusal comes before any budget', () => {
  const result = evaluate(policy, { type: 'git.push', agentId: 'clarifier' }, { hour: {}, day: { 'git.push': 99 } });
  assert.equal(result.limitedBy, 'capability');
});

test('invalid capabilities and budgets are rejected with their path', () => {
  const cases: [string, RegExp][] = [
    [POLICY.replace('may: [mail.send, "**.read"]', 'may: mail.send'), /policy\.agents\.clarifier\.may must be a list/],
    [POLICY.replace('may: [mail.send, "**.read"]', 'may: ["Mail send"]'), /policy\.agents\.clarifier\.may\[0\] "Mail send"/],
    [POLICY.replace('- git.push: { branch: "agent/*" }', '- { git.push: {}, pr.open: {} }'), /policy\.agents\.implementer\.may\[0\] must be an action type/],
    [POLICY.replace('{ branch: "agent/*" }', '{ "bad field": "x" }'), /not a valid target field name/],
    [POLICY.replace('max: 2, per: hour', 'max: -1, per: hour'), /policy\.budgets\[0\]\.max/],
    [POLICY.replace('max: 2, per: hour', 'max: 2, per: week'), /policy\.budgets\[0\]\.per must be one of hour, day/],
    [POLICY.replace('onExceed: deny', 'onExceed: ignore'), /policy\.budgets\[1\]\.onExceed/],
    [POLICY.replace('  clarifier:', '  Clarifier:'), /policy\.agents\.Clarifier is not a valid agent id/],
  ];
  for (const [source, message] of cases) {
    assert.throws(() => parsePolicy(source), (e) => e instanceof PolicyError && message.test(e.message), message.source);
  }
});
