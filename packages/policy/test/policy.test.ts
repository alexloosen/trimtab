import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { assertGuardsItsOwnChange, evaluate, matchesActionType, parsePolicy, PolicyError } from '../src/index.ts';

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

test('breakers are parsed with their defaults, and mistakes name their place', () => {
  const policy = parsePolicy(`${MINIMAL}
breakers:
  - { name: loop, when: repeat, count: 3, minutes: 30, reason: Looping. }
  - { name: refused, when: rejections, match: "mail.*", count: 3, of: 5, pause: pipeline, reason: Refused. }
  - { name: spend, when: cost, usd: 2.5, minutes: 60, pause: halt, reason: Expensive. }
`);
  assert.deepEqual(policy.breakers, [
    { name: 'loop', when: 'repeat', match: '**', count: 3, minutes: 30, pause: 'agent', reason: 'Looping.' },
    { name: 'refused', when: 'rejections', match: 'mail.*', count: 3, of: 5, pause: 'pipeline', reason: 'Refused.' },
    { name: 'spend', when: 'cost', usd: 2.5, minutes: 60, pause: 'halt', reason: 'Expensive.' },
  ]);
  assert.deepEqual(parsePolicy(MINIMAL).breakers, [], 'no breakers section, no breakers');

  const broken = (breaker: string) => () => parsePolicy(`${MINIMAL}\nbreakers:\n  - ${breaker}\n`);
  assert.throws(broken('{ name: x, when: often, reason: r }'), /policy\.breakers\[0\]\.when must be one of repeat, rejections, failures, cost/);
  assert.throws(broken('{ name: x, when: failures, count: 0, reason: r }'), /policy\.breakers\[0\]\.count must be a whole number of 1 or more/);
  assert.throws(broken('{ name: x, when: rejections, count: 5, of: 3, reason: r }'), /policy\.breakers\[0\]\.of must be at least count/);
  assert.throws(broken('{ name: x, when: cost, usd: 5, minutes: 60, match: "mail.*", reason: r }'), /policy\.breakers\[0\]\.match is not a known field/);
  assert.throws(broken('{ name: x, when: failures, count: 2, pause: everything, reason: r }'), /policy\.breakers\[0\]\.pause must be one of agent, pipeline, halt/);
  assert.throws(
    () => parsePolicy(`${MINIMAL}\nbreakers:\n  - { name: x, when: failures, count: 2, reason: r }\n  - { name: x, when: failures, count: 3, reason: r }\n`),
    /the name x is used twice/,
  );
});

test('budgets with usd limit model cost; the others limit actions', () => {
  const policy = parsePolicy(`${MINIMAL}
budgets:
  - { match: mail.send, max: 20, per: hour, reason: Bursts. }
  - { usd: 2, per: run, reason: One run. }
  - { usd: 10, per: day, reason: A day. }
`);
  assert.equal(policy.budgets.length, 1);
  assert.deepEqual(policy.costBudgets, [
    { usd: 2, per: 'run', reason: 'One run.' },
    { usd: 10, per: 'day', reason: 'A day.' },
  ]);
  const broken = (budget: string) => () => parsePolicy(`${MINIMAL}\nbudgets:\n  - ${budget}\n`);
  assert.throws(broken('{ usd: 0, per: run, reason: r }'), /policy\.budgets\[0\]\.usd must be a positive number/);
  assert.throws(broken('{ usd: 1, per: week, reason: r }'), /policy\.budgets\[0\]\.per must be one of run, hour, day/);
  assert.throws(broken('{ usd: 1, per: run, max: 3, reason: r }'), /policy\.budgets\[0\]\.max is not a known field/);
});

test('an action Trimtab cannot undo is never T1, since T1 promises reversibility', () => {
  const policy = parsePolicy(MINIMAL.replace('rules:', 'rules:\n  - { match: ticket.comment, tier: T1, reason: Internal. }'));
  assert.deepEqual(evaluate(policy, { type: 'ticket.comment', reversible: true }).tier, 'T1');
  const irreversible = evaluate(policy, { type: 'ticket.comment', reversible: false });
  assert.deepEqual([irreversible.tier, irreversible.decision], ['T2', 'queue']);
  assert.equal(irreversible.reason, "Internal. Trimtab can't undo it, though, so it counts as T2.");
  assert.equal(evaluate(policy, { type: 'mail.send', reversible: false }).tier, 'T2', 'other tiers are left alone');
});

test('a policy may not let its own change through below T3 or without a person', () => {
  assert.doesNotThrow(() => assertGuardsItsOwnChange(parsePolicy(MINIMAL)));
  const lowered = parsePolicy(`${MINIMAL}  - { match: policy.change, tier: T2, reason: Routine. }\n`);
  assert.throws(() => assertGuardsItsOwnChange(lowered), /policy.change must stay T3, but this policy rates it T2/);
  const automatic = parsePolicy(MINIMAL.replace('T3: queue', 'T3: allow'));
  assert.throws(() => assertGuardsItsOwnChange(automatic), /must wait for a person/);
  // Refusing policy changes raises the bar; that is allowed.
  const refused = parsePolicy(MINIMAL.replace('rules:', 'rules:\n  - { match: policy.change, tier: T3, decision: deny, reason: Only by CLI. }'));
  assert.doesNotThrow(() => assertGuardsItsOwnChange(refused));
});

test('undoing a policy change is a policy change too: a general undo rule may not let it through', () => {
  const general = parsePolicy(MINIMAL.replace('rules:', 'rules:\n  - { match: "**.undo", tier: T1, reason: A person asked for it. }'));
  assert.throws(() => assertGuardsItsOwnChange(general), /policy.change.undo must stay T3, but this policy rates it T2/);
});

test('the shipped default policy guards its own change', async () => {
  const shipped = parsePolicy(await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8'));
  assert.doesNotThrow(() => assertGuardsItsOwnChange(shipped));
});

test('a scoped rule cannot bypass independent policy approval', () => {
  const scoped = parsePolicy(MINIMAL + '  - { match: policy.change, agent: trimtab, tier: T3, decision: allow, reason: Scoped. }\n');
  assert.throws(() => assertGuardsItsOwnChange(scoped), /policy.change/);
});
