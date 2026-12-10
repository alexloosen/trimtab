import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluate,
  matchesPath,
  parsePolicy,
  serializePolicy,
  shadowedRules,
} from '../src/index.ts';

const EVIDENCE_POLICY = `
id: evidence-gated
tiers:
  T0: allow
  T1: allow
  T2: queue
  T3: queue
fallback:
  tier: T3
  reason: Default critical.
rules:
  - match: policy.change
    tier: T3
    reason: Policy changes need a human.
  - match: policy.change.undo
    tier: T3
    reason: Policy undo needs a human.
  - match: pr.merge
    paths:
      any: ["packages/db/migrations/**", "apps/server/src/routes/auth.ts"]
    tier: T3
    reason: Schema and auth changes stay critical even when checks pass.
  - match: pr.merge
    paths:
      only: ["docs/**", "*.md"]
    evidence:
      checksPassed: true
      reviewerApproved: true
    tier: T2
    decision: allow
    reason: Verified documentation-only changes can auto-merge.
  - match: pr.merge
    tier: T2
    reason: Standard pull request merges wait for human review.
`;

test('matchesPath handles *, **, directory depth, and Windows separators', () => {
  assert.equal(matchesPath('docs/**', 'docs/guide.md'), true);
  assert.equal(matchesPath('docs/**', 'docs/nested/deep/file.md'), true);
  assert.equal(matchesPath('docs/**', 'src/docs/file.md'), false);
  assert.equal(matchesPath('*.md', 'README.md'), true);
  assert.equal(matchesPath('*.md', 'docs/README.md'), false);
  assert.equal(matchesPath('packages/db/migrations/**', 'packages\\db\\migrations\\028.sql'), true);
});

test('evidence- and path-aware rules enforce proof-based progressive autonomy and fail closed without evidence', () => {
  const policy = parsePolicy(EVIDENCE_POLICY);

  // Without evidence: fails closed to default T2 queue rule.
  const noEvidence = evaluate(policy, { type: 'pr.merge' });
  assert.equal(noEvidence.tier, 'T2');
  assert.equal(noEvidence.decision, 'queue');

  // Docs-only with checks passed AND reviewer approved → auto-allowed!
  const verifiedDocs = evaluate(policy, {
    type: 'pr.merge',
    evidence: { touchedPaths: ['docs/roadmap.md', 'README.md'], checksPassed: true, reviewerApproved: true },
  });
  assert.equal(verifiedDocs.decision, 'allow');
  assert.match(verifiedDocs.rule, /paths\.only/);
  assert.match(verifiedDocs.rule, /checksPassed=true/);

  // Docs-only with failing checks → does not match allow rule, queues as T2.
  const failedDocs = evaluate(policy, {
    type: 'pr.merge',
    evidence: { touchedPaths: ['docs/roadmap.md'], checksPassed: false, reviewerApproved: true },
  });
  assert.equal(failedDocs.decision, 'queue');

  // Migration file touched → matches T3 rule even when checks & review pass!
  const migration = evaluate(policy, {
    type: 'pr.merge',
    evidence: {
      touchedPaths: ['docs/roadmap.md', 'packages/db/migrations/099_test.sql'],
      checksPassed: true,
      reviewerApproved: true,
    },
  });
  assert.equal(migration.tier, 'T3');
  assert.equal(migration.decision, 'queue');

  // Earlier path/evidence rules do not falsely shadow later general rules.
  assert.deepEqual(shadowedRules(policy), []);

  // Round-trip through browser-safe serializer.
  const { version: _v, ...draft } = policy;
  void _v;
  const reparsed = parsePolicy(serializePolicy(draft));
  assert.deepEqual(reparsed.rules, policy.rules);
});
