import assert from 'node:assert/strict';
import { test } from 'node:test';
import { evaluate, requireApproval, parsePolicy, PolicyError, shadowedRules } from '../src/index.ts';

const SCOPED = `
id: scoped
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - match: mail.send
    agent: clarifier
    target: { to: "*@example.com" }
    tier: T2
    decision: allow
    reason: Its follow-up questions to example.com have a track record.
  - match: mail.send
    agent: clarifier
    tier: T2
    reason: Its other mail waits.
  - { match: mail.send, tier: T2, reason: Reaches the customer. }
`;

test('a rule for one agent and target applies only to that agent and matching targets; the first that applies wins', () => {
  const policy = parsePolicy(SCOPED);
  const rate = (agentId: string | undefined, to: string) => evaluate(policy, { type: 'mail.send', agentId, target: { to } });
  assert.deepEqual(
    [rate('clarifier', 'maria@example.com').decision, rate('clarifier', 'maria@example.com').rule],
    ['allow', 'mail.send (agent clarifier, to *@example.com)'],
  );
  assert.deepEqual([rate('clarifier', 'boss@elsewhere.org').decision, rate('clarifier', 'boss@elsewhere.org').rule], ['queue', 'mail.send (agent clarifier)']);
  assert.deepEqual([rate('intake', 'maria@example.com').decision, rate('intake', 'maria@example.com').rule], ['queue', 'mail.send']);
  // Rated without an agent (e.g. to describe a type in general), only rules for any agent apply.
  assert.equal(rate(undefined, 'maria@example.com').rule, 'mail.send');
});

test('a scoped rule names a valid agent and at least one target field', () => {
  const rule = (extra: string) => parsePolicy(`${SCOPED.split('rules:')[0]}rules:\n  - { match: mail.send, tier: T2, reason: R., ${extra} }\n`);
  assert.throws(() => rule('agent: "Not An Id"'), (error) => error instanceof PolicyError && /agent "Not An Id" is not a valid agent id/.test(error.message));
  assert.throws(() => rule('target: {}'), /target must name at least one field/);
  assert.throws(() => rule('target: { "to-address": "*" }'), /is not a valid target field name/);
  assert.throws(() => rule('target: { to: 3 }'), /must be a non-empty string/);
});

test('rules hidden behind earlier ones are found; narrower rules first are fine', () => {
  assert.deepEqual(shadowedRules(parsePolicy(SCOPED)), []);
  const hidden = parsePolicy(`
id: hidden
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: "mail.*", tier: T2, reason: All mail. }
  - { match: mail.send, agent: clarifier, tier: T2, decision: allow, reason: Never reached. }
  - { match: "**.read", tier: T0, reason: Reads. }
  - { match: "**.read", target: { mailbox: support }, tier: T1, reason: Never reached either. }
  - { match: "repo.*.read", tier: T1, reason: "Overlap the check can't tell, so it stays quiet." }
`);
  assert.deepEqual(shadowedRules(hidden), [
    { index: 1, rule: 'mail.send (agent clarifier)', by: 'mail.*' },
    { index: 3, rule: '**.read (mailbox support)', by: '**.read' },
  ]);
});

test('requiring approval for Clarifier leaves Intake alone and refuses a redundant or conditional edit', () => {
  const scoped = parsePolicy(SCOPED);
  assert.equal(requireApproval(scoped, 'clarifier', 'mail.send').kind, 'blocked');
  assert.equal(requireApproval(scoped, 'intake', 'mail.send').kind, 'unchanged');
  const policy: typeof scoped = { ...scoped, rules: [{ match: 'mail.*', tier: 'T2', decision: 'allow', reason: 'Internal trial' } as const] };
  const change = requireApproval(policy, 'clarifier', 'mail.send');
  assert.equal(change.kind, 'insert');
  policy.rules.splice(change.index, 0, change.rule);
  assert.equal(evaluate(policy, { type: 'mail.send', agentId: 'clarifier' }).decision, 'queue');
  assert.equal(evaluate(policy, { type: 'mail.send', agentId: 'intake' }).decision, 'allow');
  assert.equal(requireApproval(policy, 'clarifier', 'mail.send').kind, 'unchanged');
});
