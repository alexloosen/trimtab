import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import type { Action, AuditEntry, PolicySimulationResult, ShadowReport } from '@trimtab/core';
import { parsePolicy } from '@trimtab/policy';
import { loadConfig } from '../src/config.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';

const SHADOW_POLICY_YAML = `
id: shadow-test
tiers:
  T0: allow
  T1: allow
  T2: queue
  T3: queue
fallback:
  tier: T2
  reason: Default fallback
agents:
  clarifier:
    may:
      - mail.send
      - mail.draft
  trimtab:
    may:
      - policy.change
rules:
  - match: policy.change
    tier: T3
    decision: queue
    reason: Policy changes need four-eyes approval.
  - match: policy.change.undo
    tier: T3
    decision: queue
    reason: Undoing policy changes needs four-eyes approval.
  - match: mail.send
    tier: T2
    decision: queue
    reason: Outbound email waits for approval.
  - match: mail.draft
    tier: T1
    decision: allow
    reason: Drafts are internal.
breakers:
  - name: repeat-mail
    when: repeat
    match: mail.send
    count: 2
    minutes: 30
    reason: Duplicate email loop.
`;

const STRICTER_CANDIDATE_YAML = `
id: shadow-test-stricter
tiers:
  T0: allow
  T1: allow
  T2: queue
  T3: queue
fallback:
  tier: T2
  reason: Default fallback
agents:
  clarifier:
    may:
      - mail.draft
  trimtab:
    may:
      - policy.change
rules:
  - match: policy.change
    tier: T3
    decision: queue
    reason: Policy changes need four-eyes approval.
  - match: policy.change.undo
    tier: T3
    decision: queue
    reason: Undoing policy changes needs four-eyes approval.
  - match: mail.send
    tier: T2
    decision: deny
    reason: Outbound email temporarily blocked.
  - match: mail.draft
    tier: T2
    decision: queue
    reason: Drafts now require review.
`;

const context = useTestApp({
  policy: fixedPolicy(parsePolicy(SHADOW_POLICY_YAML)),
  shadowMode: { enabled: true, match: [] },
});
const api = apiClient(context);

test('a repeat breaker cannot release a blocked credential in Shadow Mode', async () => {
  const token = await api.registerAgent('clarifier');
  const item = await api.openCase();
  const input = { payload: { subject: 'Status', body: 'password=OPAQUE_FIXTURE' } };
  const first = await api.propose(token, item.id, input);
  const repeated = await api.propose(token, item.id, input);
  assert.equal(first.status, 'rejected');
  assert.equal(repeated.status, 'rejected');
  assert.match(repeated.riskReason ?? '', /repeat-mail/);
  assert.doesNotMatch(JSON.stringify([first, repeated, await api.auditEntries()]), /OPAQUE_FIXTURE/);
  assert.equal((await api.verify()).ok, true);
});

test('Shadow Mode allows matching actions through while recording would-have queued/denied/tripped in audit log and impact report', async () => {
  const token = await api.registerAgent('clarifier');
  const openCase = await api.openCase('Onboarding shadow case');

  // 1. mail.send would normally be queued (T2). Under Shadow Mode it proceeds as approved!
  const p1 = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        caseId: openCase.id,
        type: 'mail.send',
        target: { to: 'customer@example.com' },
        payload: { subject: 'Hello', body: 'Status update.' },
        reason: 'Notify customer.',
      },
    },
    'anonymous',
  );
  assert.equal(p1.statusCode, 201, p1.body);
  const a1 = p1.json<Action>();
  assert.equal(a1.status, 'approved');
  assert.match(a1.riskReason ?? '', /\[Shadow mode\] Would have queued \(T2\)/);

  // 2. Identical second mail.send would ALSO trip the repeat-mail breaker — observed, not paused!
  const p2 = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        caseId: openCase.id,
        type: 'mail.send',
        target: { to: 'customer@example.com' },
        payload: { subject: 'Hello', body: 'Status update.' },
        reason: 'Notify customer again.',
      },
    },
    'anonymous',
  );
  assert.equal(p2.statusCode, 201, p2.body);
  assert.equal(p2.json<Action>().status, 'approved');

  // Agent is NOT paused by the shadowed breaker.
  const agent = (await api.inject({ method: 'GET', url: '/api/agents/clarifier' }, 'auditor')).json<{ status: string }>();
  assert.equal(agent.status, 'active');

  // 3. An action outside clarifier's capabilities (git.push) would normally be denied — shadowed too!
  const p3 = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        caseId: openCase.id,
        type: 'git.push',
        target: { repo: 'acme/app', branch: 'agent/fix' },
        payload: { commit: 'a'.repeat(40) },
        reason: 'Push branch.',
      },
    },
    'anonymous',
  );
  assert.equal(p3.statusCode, 201, p3.body);
  assert.equal(p3.json<Action>().status, 'approved');
  assert.match(p3.json<Action>().riskReason ?? '', /\[Shadow mode\] Would have denied/);

  // 4. policy.change is NEVER shadowed!
  const defaultSource = await readFile(loadConfig({}).policyFile, 'utf8');
  await context.services.policyVersions.fromFile(defaultSource, 'default.yaml', { type: 'system', id: 'server' });
  const policyChangeRes = await api.inject(
    {
      method: 'POST',
      url: '/api/policy/changes',
      payload: { source: STRICTER_CANDIDATE_YAML, summary: 'Tighten mail rules' },
    },
    'admin',
  );
  assert.equal(policyChangeRes.statusCode, 201, policyChangeRes.body);
  const policyChange = policyChangeRes.json<Action>();
  assert.equal(policyChange.status, 'queued', 'policy.change must never be bypassed by Shadow Mode');
  assert.equal(policyChange.riskTier, 'T3');

  // 5. Shadow Mode impact report summarizes all shadowed actions cleanly.
  const reportRes = await api.inject({ method: 'GET', url: '/api/policy/shadow-report' }, 'auditor');
  assert.equal(reportRes.statusCode, 200, reportRes.body);
  const report = reportRes.json<ShadowReport>();
  assert.equal(report.enabled, true);
  assert.equal(report.totalShadowed, 3);
  assert.equal(report.wouldQueue, 2);
  assert.equal(report.wouldDeny, 1);
  assert.equal(report.wouldTrip, 1);
  assert.equal(report.byAgentAndType.length, 2);
  assert.equal(report.recent.length, 3);

  // 6. Audit chain verifies and records shadowed: true on action.evaluated.
  const auditEntries = (await api.inject({ method: 'GET', url: '/api/audit' }, 'auditor')).json<{ entries: AuditEntry[] }>().entries;
  assert.equal(auditEntries.filter((e) => e.eventType === 'action.evaluated' && e.payload.shadowed === true).length, 3);
  const verify = await api.inject({ method: 'GET', url: '/api/audit/verify' }, 'auditor');
  assert.equal(verify.json<{ ok: boolean }>().ok, true);
});

test('POST /api/policy/simulate replays historical actions read-only and reports stricter/looser impact', async () => {
  const token = await api.registerAgent('clarifier');
  const openCase = await api.openCase('Simulation baseline case');

  // Propose 1 mail.draft (currently T1 allow) and 1 mail.send (currently T2 queue).
  const draftRes = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        caseId: openCase.id,
        type: 'mail.draft',
        target: { to: 'customer@example.com' },
        payload: { subject: 'Draft', body: 'Internal draft.' },
        reason: 'Draft reply.',
      },
    },
    'anonymous',
  );
  assert.equal(draftRes.statusCode, 201, draftRes.body);

  const sendRes = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        caseId: openCase.id,
        type: 'mail.send',
        target: { to: 'customer@example.com' },
        payload: { subject: 'Send', body: 'Outbound.' },
        reason: 'Send reply.',
      },
    },
    'anonymous',
  );
  assert.equal(sendRes.statusCode, 201, sendRes.body);

  // Non-admins cannot run simulator.
  const forbidden = await api.inject(
    { method: 'POST', url: '/api/policy/simulate', payload: { source: STRICTER_CANDIDATE_YAML, limit: 50 } },
    'approver',
  );
  assert.equal(forbidden.statusCode, 403);

  const beforeAuditCount = (await api.inject({ method: 'GET', url: '/api/audit' }, 'auditor')).json<{ total: number }>().total;

  // Admin simulates the stricter policy against historical actions.
  const simRes = await api.inject(
    { method: 'POST', url: '/api/policy/simulate', payload: { source: STRICTER_CANDIDATE_YAML, limit: 50 } },
    'admin',
  );
  assert.equal(simRes.statusCode, 200, simRes.body);
  const sim = simRes.json<PolicySimulationResult>();
  assert.equal(sim.replayedCount, 2);
  assert.equal(sim.stricterCount, 2);
  assert.equal(sim.looserCount, 0);
  assert.equal(sim.unchangedCount, 0);
  assert.equal(sim.newlyQueued, 1);
  assert.equal(sim.newlyDenied, 1);
  assert.equal(sim.changed.length, 2);

  // Read-only guarantee: audit log count did not change.
  const afterAuditCount = (await api.inject({ method: 'GET', url: '/api/audit' }, 'auditor')).json<{ total: number }>().total;
  assert.equal(afterAuditCount, beforeAuditCount);
});
