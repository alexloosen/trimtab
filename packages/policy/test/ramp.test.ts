import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { evaluate, parsePolicy, PolicyError, trustRampFor, withRuleFor } from '../src/index.ts';

const BASE = `id: ramp
# What runs on its own and what waits.
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: "**.read", tier: T0, reason: Read-only. }
  # Mail reaches the customer.
  - { match: mail.send, tier: T2, reason: Reaches the customer. }
trustRamp:
  - { match: mail.send, after: 10, reason: Routine questions to a customer. }
`;

test('the trust ramp section names types and how many clean approvals earn trust', () => {
  const policy = parsePolicy(BASE);
  assert.deepEqual(trustRampFor(policy, 'mail.send'), { match: 'mail.send', after: 10, reason: 'Routine questions to a customer.' });
  assert.equal(trustRampFor(policy, 'pr.merge'), undefined);
  assert.throws(() => parsePolicy(BASE.replace('after: 10', 'after: 1')), (error) => error instanceof PolicyError && /one approval is no track record/.test(error.message));
  assert.throws(() => parsePolicy(BASE.replace('after: 10', 'after: 10, by: me')), /by is not a known field/);
});

test('a rule for one agent goes before the rule it overrides, and the rest of the file stays as it was', () => {
  const policy = parsePolicy(BASE);
  const source = withRuleFor(BASE, policy, {
    match: 'mail.send',
    agent: 'clarifier',
    tier: 'T2',
    decision: 'allow',
    reason: 'Trust ramp: 10 approved unchanged.',
  });
  const ramped = parsePolicy(source);
  assert.equal(evaluate(ramped, { type: 'mail.send', agentId: 'clarifier' }).decision, 'allow');
  assert.equal(evaluate(ramped, { type: 'mail.send', agentId: 'intake' }).decision, 'queue');
  assert.match(source, /# What runs on its own and what waits\./);
  assert.match(source, /# Mail reaches the customer\./);
  assert.deepEqual(
    ramped.rules.map((rule) => rule.match),
    ['**.read', 'mail.send', 'mail.send'],
  );
});

test('the shipped policy takes a ramped rule and stays valid', async () => {
  const shipped = await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8');
  const policy = parsePolicy(shipped);
  const ramped = parsePolicy(withRuleFor(shipped, policy, { match: 'mail.send', agent: 'clarifier', tier: 'T2', decision: 'allow', reason: 'Earned.' }));
  assert.equal(evaluate(ramped, { type: 'mail.send', agentId: 'clarifier', target: { to: 'maria@example.com' } }).decision, 'allow');
  assert.equal(ramped.rules.length, policy.rules.length + 1);
});
