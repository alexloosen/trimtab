import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { diffLines } from '@trimtab/core/domain';
import { assertGuardsItsOwnChange, parsePolicy } from '../src/index.ts';
import { applyPolicyDraft, parsePolicyDraft, serializePolicy, validatePolicyDraft, type PolicyDraft } from '../src/codec.ts';

function withoutVersion(policy: ReturnType<typeof parsePolicy>): PolicyDraft {
  const { version: _ignored, ...draft } = policy;
  void _ignored;
  return draft;
}

test('serializePolicy round-trips the shipped default policy cleanly', async () => {
  const shipped = await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8');
  const parsed = parsePolicy(shipped);
  const draft = withoutVersion(parsed);

  const yaml = serializePolicy(draft);
  const reparsed = parsePolicy(yaml);
  assert.deepEqual(withoutVersion(reparsed), draft);
  assert.doesNotThrow(() => assertGuardsItsOwnChange(reparsed));
});

test('serializePolicy round-trips scoped rules, agents: null, all breaker variants, budgets, and trustRamp', () => {
  const draft: PolicyDraft = {
    id: 'custom-policy',
    description: 'Comprehensive policy test.',
    tiers: { T0: 'allow', T1: 'allow', T2: 'queue', T3: 'deny' },
    fallback: { tier: 'T3', reason: 'Denied unless covered.' },
    rules: [
      { match: 'mail.send', agent: 'clarifier', target: { to: '*@example.com' }, tier: 'T2', decision: 'allow', reason: 'Trusted domain.' },
      { match: 'policy.change', tier: 'T3', decision: 'queue', reason: 'Needs human.' },
      { match: 'policy.change.undo', tier: 'T3', decision: 'queue', reason: 'Needs human.' },
    ],
    agents: null,
    budgets: [
      { match: 'mail.send', max: 5, per: 'hour', onExceed: 'queue', reason: 'Rate limit.' },
      { match: '**', max: 100, per: 'day', onExceed: 'deny', reason: 'Hard cap.' },
    ],
    costBudgets: [
      { usd: 2.5, per: 'run', reason: 'Single run cap.' },
      { usd: 15, per: 'day', reason: 'Daily cap.' },
    ],
    breakers: [
      { name: 'dup', when: 'repeat', match: 'mail.*', count: 3, minutes: 10, pause: 'agent', reason: 'Loop.' },
      { name: 'rej', when: 'rejections', match: '**', count: 3, of: 5, pause: 'pipeline', reason: 'Too many rejections.' },
      { name: 'fail', when: 'failures', match: 'git.push', count: 2, pause: 'agent', reason: 'Failing pushes.' },
      { name: 'burn', when: 'cost', usd: 8, minutes: 60, pause: 'halt', reason: 'Spend spike.' },
    ],
    trustRamp: [{ match: 'ticket.create', after: 5, reason: 'Low risk.' }],
  };

  const yaml = serializePolicy(draft);
  const parsed = parsePolicy(yaml);
  assert.deepEqual(withoutVersion(parsed), draft);
});

test('applyPolicyDraft returns baseSource untouched when nothing semantically changed', async () => {
  const shipped = await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8');
  const draft = parsePolicyDraft(shipped);
  assert.equal(applyPolicyDraft(shipped, draft), shipped);
});

test('applyPolicyDraft preserves comments and produces minimal diff for a single capability edit', async () => {
  const shipped = await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8');
  const draft = parsePolicyDraft(shipped);
  assert.ok(draft.agents);
  const nextDraft: PolicyDraft = {
    ...draft,
    agents: {
      ...draft.agents,
      planner: {
        may: [...draft.agents.planner!.may, { match: 'issue.close', target: {} }],
      },
    },
  };

  const updated = applyPolicyDraft(shipped, nextDraft);
  assert.match(updated, /# Undoing what reached people/);
  assert.match(updated, /# Circuit breakers/);
  assert.deepEqual(parsePolicyDraft(updated), nextDraft);

  const changes = diffLines(shipped, updated).filter((line) => line.kind !== 'same');
  assert.ok(changes.length <= 8, `Expected small diff, got ${changes.length} changed lines:\n${changes.map((c) => `${c.kind} ${c.text}`).join('\n')}`);
});

test('applyPolicyDraft handles adding, removing, and emptying agents cleanly', async () => {
  const shipped = await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8');
  const draft = parsePolicyDraft(shipped);
  assert.ok(draft.agents);

  // Add a new agent while keeping all existing agents and comments intact
  const withNewAgent: PolicyDraft = {
    ...draft,
    agents: {
      ...draft.agents,
      triage: { may: [{ match: 'ticket.create', target: { board: 'support' } }] },
    },
  };
  const addedYaml = applyPolicyDraft(shipped, withNewAgent);
  assert.deepEqual(parsePolicyDraft(addedYaml), withNewAgent);

  // Remove all agents (explicit empty agents: {}) vs unrestricted (agents: null)
  const emptyAgents: PolicyDraft = { ...draft, agents: {} };
  const emptyYaml = applyPolicyDraft(shipped, emptyAgents);
  assert.deepEqual(parsePolicyDraft(emptyYaml), emptyAgents);

  const unrestricted: PolicyDraft = { ...draft, agents: null };
  const unrestrictedYaml = applyPolicyDraft(shipped, unrestricted);
  assert.deepEqual(parsePolicyDraft(unrestrictedYaml), unrestricted);
});

test('validatePolicyDraft catches syntax errors, self-change guard violations, and shadowed rules', () => {
  const invalidYaml = 'id: [broken';
  assert.equal(validatePolicyDraft(invalidYaml).valid, false);

  const loweredGuard = `
id: test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Fallback. }
rules:
  - { match: policy.change, tier: T2, reason: Too low. }
`;
  const guardRes = validatePolicyDraft(loweredGuard);
  assert.equal(guardRes.valid, false);
  assert.match(guardRes.error ?? '', /policy\.change must stay T3/);

  const shadowed = `
id: test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Fallback. }
rules:
  - { match: "mail.*", tier: T2, reason: All mail. }
  - { match: mail.send, tier: T1, reason: Hidden behind mail.*. }
`;
  const shadowedRes = validatePolicyDraft(shadowed);
  assert.equal(shadowedRes.valid, true);
  assert.equal(shadowedRes.shadowedRules.length, 1);
  assert.equal(shadowedRes.shadowedRules[0]?.index, 1);
});

test('browser-safe codec entry point contains no node: imports', async () => {
  for (const file of ['codec.ts', 'parse-draft.ts', 'serialize.ts', 'evaluate.ts', 'guard.ts', 'patterns.ts', 'types.ts']) {
    const content = await readFile(new URL(`../src/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(content, /from ['"]node:/, `${file} must remain browser-safe without node: imports`);
  }
});

test('a scoped approval exception preserves comments and order in the existing rule list', async () => {
  const source = await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8');
  const draft = parsePolicyDraft(source);
  const updated = applyPolicyDraft(source, { ...draft, rules: [
    { match: 'mail.send', agent: 'clarifier', tier: 'T2', decision: 'queue', reason: 'Require review.' },
    ...draft.rules,
  ] });
  assert.ok(updated.includes('# Undoing what reached people'));
  assert.deepEqual(parsePolicyDraft(updated).rules.slice(1), draft.rules);
});

test('changing only a payload safeguard preserves custom patterns and unrelated fields', async () => {
  const source = await readFile(new URL('../../../policies/default.yaml', import.meta.url), 'utf8') +
    '\nguardrails:\n  customPatterns: [{ name: private, kind: secret, pattern: SAMPLE }]\n';
  const draft = parsePolicyDraft(source);
  assert.ok(draft.guardrails);
  const changed: PolicyDraft = { ...draft, guardrails: { ...draft.guardrails, pii: 'deny' } };
  const updated = applyPolicyDraft(source, changed);
  assert.deepEqual(parsePolicyDraft(updated), changed);
  assert.ok(updated.includes('# Undoing what reached people'));
});
