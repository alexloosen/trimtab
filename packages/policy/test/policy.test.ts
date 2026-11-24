import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { evaluate, matchesActionType, parsePolicy, PolicyError } from '../src/index.ts';

const MINIMAL = `
id: test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: "**.read", tier: T0, reason: Read-only. }
  - { match: mail.send, tier: T2, reason: Leaves the house. }
  - { match: "payment.*", tier: T3, decision: deny, reason: Not allowed. }
`;

test('patterns: * is one segment, ** is any number', () => {
  assert.ok(matchesActionType('mail.send', 'mail.send'));
  assert.ok(!matchesActionType('mail.send', 'mail.sendx'));
  assert.ok(matchesActionType('mail.*', 'mail.send'));
  assert.ok(!matchesActionType('mail.*', 'mail.send.now'));
  assert.ok(matchesActionType('**.read', 'repo.read'));
  assert.ok(matchesActionType('**.read', 'repo.file.read'));
  assert.ok(!matchesActionType('**.read', 'repo.write'));
  assert.ok(matchesActionType('payment.**', 'payment.card.charge'));
});

test('the first matching rule decides, through the tier mapping', () => {
  const policy = parsePolicy(MINIMAL);
  assert.deepEqual(evaluate(policy, { type: 'repo.read' }), {
    tier: 'T0',
    decision: 'allow',
    reason: 'Read-only.',
    rule: '**.read',
    limitedBy: null,
    policyVersion: policy.version,
  });
  assert.equal(evaluate(policy, { type: 'mail.send' }).decision, 'queue');
});

test('a rule can override the decision of its tier', () => {
  const result = evaluate(parsePolicy(MINIMAL), { type: 'payment.charge' });
  assert.equal(result.tier, 'T3');
  assert.equal(result.decision, 'deny');
});

test('unknown action types fall back', () => {
  const result = evaluate(parsePolicy(MINIMAL), { type: 'db.drop' });
  assert.deepEqual([result.tier, result.decision, result.rule], ['T3', 'queue', 'fallback']);
});

test('the version changes with the source and not otherwise', () => {
  const a = parsePolicy(MINIMAL);
  assert.equal(parsePolicy(MINIMAL).version, a.version);
  assert.notEqual(parsePolicy(`${MINIMAL}\n# edited\n`).version, a.version);
  assert.match(a.version, /^test@[0-9a-f]{12}$/);
  assert.equal(parsePolicy(MINIMAL.replace(/\n/g, '\r\n')).version, a.version, 'line endings do not change the version');
});

test('invalid policies are rejected with the offending path', () => {
  const cases: [string, RegExp][] = [
    ['id: test', /policy.tiers/],
    [MINIMAL.replace('T2: queue', 'T2: maybe'), /policy\.tiers\.T2/],
    [MINIMAL.replace('tier: T2', 'tier: T9'), /policy\.rules\[1\]\.tier/],
    [MINIMAL.replace('match: mail.send', 'match: "Mail send"'), /policy\.rules\[1\]\.match/],
    [`${MINIMAL}\nextra: 1\n`, /policy\.extra/],
    ['- just a list', /mapping/],
    ['id: [unclosed', /Invalid YAML/],
  ];
  for (const [source, message] of cases) assert.throws(() => parsePolicy(source), (e) => e instanceof PolicyError && message.test(e.message), source);
});

test('the shipped default policy is valid and covers the reference pipeline', async () => {
  const policy = parsePolicy(await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8'));
  const tierOf = (type: string) => evaluate(policy, { type }).tier;
  assert.equal(tierOf('mail.read'), 'T0');
  assert.equal(tierOf('ticket.create'), 'T1');
  assert.equal(tierOf('git.push'), 'T1');
  assert.equal(tierOf('mail.send'), 'T2');
  assert.equal(tierOf('pr.merge'), 'T2');
  assert.equal(tierOf('deploy.production'), 'T3');
  assert.equal(evaluate(policy, { type: 'payment.card.charge' }).decision, 'deny');

  // Every role of the reference pipeline is granted what it needs, and only that.
  const may = (agentId: string, type: string, target: Record<string, unknown> = {}) =>
    evaluate(policy, { type, agentId, target }, { hour: {}, day: {} }).limitedBy !== 'capability';
  assert.ok(may('clarifier', 'mail.send'));
  assert.ok(!may('clarifier', 'deploy.production'));
  assert.ok(may('implementer', 'git.push', { branch: 'agent/fit-42' }));
  assert.ok(!may('implementer', 'git.push', { branch: 'main' }));
  assert.ok(may('release', 'deploy.production'));
  assert.ok(!may('intake', 'payment.card.charge'));
  assert.ok(!may('someone-else', 'mail.read'));
});
