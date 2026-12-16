import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { Action, PlanReviewGate } from '@trimtab/core';
import { parsePipeline } from '@trimtab/pipeline';
import { parsePolicy } from '@trimtab/policy';
import { createServices, DEFAULT_RUNNER_OPTIONS, pipelineEventOf } from '../src/services/index.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';
import { ScriptedLauncher, testRole } from './scripted-launcher.ts';

const context = useTestApp();
const api = apiClient(context);
const SHIPPED_PIPELINE = parsePipeline(readFileSync(new URL('../../../pipelines/customer-request.yaml', import.meta.url), 'utf8'));
const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-plan-review-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));

test('plan.propose uses plannedPaths for path-aware policy rating on both propose and amend', async () => {
  const opened = await api.openCase('Structured plan paths');
  const plannerToken = await api.registerAgent('planner');

  // Ordinary paths stay T2 under the shipped default policy.
  const regularRes = await context.app.inject({
    method: 'POST',
    url: '/api/actions',
    headers: { authorization: `Bearer ${plannerToken}` },
    payload: {
      caseId: opened.id,
      type: 'plan.propose',
      target: { case: `TT-${opened.number}` },
      payload: {
        summary: 'Update button copy',
        plan: 'Adjust inbox button label and test.',
        plannedPaths: ['apps/console/src/components/ActionCard.tsx'],
        tasks: ['Update label in ActionCard', 'Run console typecheck'],
        acceptanceCriteria: ['Button shows updated copy.'],
        assumptions: ['No API changes needed.'],
        outOfScope: ['Keyboard shortcuts.'],
        guidelineChecks: [{ guideline: 'Keep UI text in English', status: 'pass' }],
      },
      reason: 'Small UI copy change.',
    },
  });
  assert.equal(regularRes.statusCode, 201, regularRes.body);
  const regular = regularRes.json<Action>();
  assert.equal(regular.riskTier, 'T2');
  assert.equal(regular.status, 'queued');

  // Sensitive paths (migrations/auth) escalate immediately to T3.
  const sensitiveRes = await context.app.inject({
    method: 'POST',
    url: '/api/actions',
    headers: { authorization: `Bearer ${plannerToken}` },
    payload: {
      caseId: opened.id,
      type: 'plan.propose',
      target: { case: `TT-${opened.number}` },
      payload: {
        summary: 'Add session metadata column',
        plan: 'Add migration and update auth middleware.',
        plannedPaths: ['packages\\db\\migrations\\032_sessions.sql', './apps/server/src/routes/auth.ts'],
      },
      reason: 'Touches database schema and authentication.',
    },
  });
  assert.equal(sensitiveRes.statusCode, 201, sensitiveRes.body);
  const sensitive = sensitiveRes.json<Action>();
  assert.equal(sensitive.riskTier, 'T3');
  assert.equal(sensitive.status, 'queued');

  // Amending a T2 plan to include a migration path escalates it transactionally to T3.
  const amendedRes = await api.inject(
    {
      method: 'POST',
      url: `/api/actions/${regular.id}/amend`,
      payload: {
        payload: {
          ...regular.payload,
          plannedPaths: ['apps/console/src/components/ActionCard.tsx', 'packages/db/migrations/033_copy.sql'],
        },
        comment: 'Also needs a migration.',
      },
    },
    'approver',
  );
  assert.equal(amendedRes.statusCode, 200, amendedRes.body);
  const amended = amendedRes.json<Action>();
  assert.equal(amended.riskTier, 'T3');
  assert.equal(amended.status, 'queued');

  // Omitting plannedPaths fails closed: cannot match a looser `paths.only` allow rule.
  const docsAllowPolicy = parsePolicy(`
id: docs-allow
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Fallback. }
rules:
  - { match: policy.change, tier: T3, reason: Policy change. }
  - { match: policy.change.undo, tier: T3, reason: Policy undo. }
  - match: plan.propose
    paths: { only: ["docs/**"] }
    tier: T1
    decision: allow
    reason: Docs-only plans auto-approve.
  - { match: plan.propose, tier: T2, reason: Default plan review. }
agents:
  planner: { may: [plan.propose] }
`);
  const docsServices = createServices(context.pool, fixedPolicy(docsAllowPolicy));
  const noPaths = await docsServices.actions.propose({
    caseId: opened.id,
    agentId: 'planner',
    type: 'plan.propose',
    target: { case: `TT-${opened.number}` },
    payload: { summary: 'No paths listed', plan: 'Will edit something.' },
    reason: 'Missing plannedPaths should fail closed.',
  });
  assert.equal(noPaths.riskTier, 'T2');
  assert.equal(noPaths.status, 'queued');

  const docsOnly = await docsServices.actions.propose({
    caseId: opened.id,
    agentId: 'planner',
    type: 'plan.propose',
    target: { case: `TT-${opened.number}` },
    payload: { summary: 'Docs update', plan: 'Update README.', plannedPaths: ['docs/guide.md'] },
    reason: 'Docs-only plan.',
  });
  assert.equal(docsOnly.riskTier, 'T1');
  assert.equal(docsOnly.status, 'approved');
});

test('automated plan-review gate holds notifications and approval until reviewer finishes, then exposes verdict and findings', async () => {
  for (const id of ['planner', 'reviewer']) await api.registerAgent(id);
  const sentNotices: string[] = [];
  const fakeMailer = {
    from: { address: 'trimtab@trimtab.test', name: 'Trimtab' },
    send: async (msg: { subject: string }) => {
      sentNotices.push(msg.subject);
    },
  };
  await context.pool.query("UPDATE users SET email = 'approver@trimtab.test', notify_by_email = true WHERE id = 'approver'");

  const launcher = new ScriptedLauncher();
  const gated = createServices(context.pool, fixedPolicy(context.policy), {
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map(['planner', 'reviewer'].map((id) => [id, testRole(id)])),
      runsDir,
      onError: (error) => assert.fail(String(error)),
    },
    pipeline: { pipeline: SHIPPED_PIPELINE, pollMs: 60_000, onError: (error) => assert.fail(String(error)) },
    notifications: { mailer: fakeMailer as never, publicUrl: 'http://127.0.0.1:4100', codeTtlHours: 72, onError: (error) => assert.fail(String(error)) },
  });
  await gated.pipeline.runOnce();

  const opened = await api.openCase('Plan review gate');
  const plan = await gated.actions.propose({
    caseId: opened.id,
    agentId: 'planner',
    type: 'plan.propose',
    target: { case: `TT-${opened.number}` },
    payload: {
      summary: 'Add export CSV endpoint',
      plan: 'Create export handler and stream CSV.',
      plannedPaths: ['apps/server/src/routes/export.ts'],
      tasks: ['Add export route', 'Add tests'],
      acceptanceCriteria: ['CSV downloads cleanly.'],
    },
    reason: 'Plan ready for review.',
  });
  assert.equal(plan.status, 'queued');

  // Notification is held and human approval is blocked while automated plan review is pending.
  await gated.approvals.settled();
  assert.equal(sentNotices.length, 0, 'human notification is held until automated plan review completes');

  const beforeGate = await gated.planReviewGate(plan.id);
  assert.equal(beforeGate.required, true);
  assert.equal(beforeGate.blocked, true);
  assert.equal(beforeGate.verdict, null);
  const waiting = await gated.actions.withReviewStatus([plan]);
  assert.equal(waiting[0]?.waitingForReview, true);
  assert.equal((await gated.cases.list()).find(item => item.id === opened.id)?.queuedCount, 0);
  assert.equal((await gated.cases.cockpit(null)).queuedActionsCount, 0);

  await assert.rejects(
    gated.actions.decide(plan.id, { revision: plan.revision, approve: true, by: { type: 'human', id: 'approver' } }),
    /Waiting for automated plan review/,
  );

  // Pipeline triggers the reviewer run on action.queued (plan.propose), which submits plan.review.
  launcher.script = async (spec) => {
    assert.equal(spec.role.id, 'reviewer');
    const review = await gated.actions.propose({
      caseId: opened.id,
      agentId: 'reviewer',
      type: 'plan.review',
      target: { case: `TT-${opened.number}`, planActionId: plan.id, planRevision: plan.revision },
      payload: {
        verdict: 'changes_requested',
        summary: 'Missing authorization check in plan.',
        findings: ['Declare requireRole on the new export route.', 'Add tenant isolation test.'],
      },
      reason: 'Automated pre-code plan review.',
    });
    assert.equal(review.status, 'approved');
    return { result: 'Submitted plan review.' };
  };

  await gated.pipeline.runOnce();
  await gated.runs.settled();
  await gated.execution.drain();
  await gated.approvals.settled();

  // Notification is released after automated plan review completes.
  assert.equal(sentNotices.length, 1, 'human notification is sent once automated plan review completes');

  const afterGate = await gated.planReviewGate(plan.id);
  const ready = await gated.actions.withReviewStatus([plan]);
  assert.equal(ready[0]?.waitingForReview, false);
  assert.equal((await gated.cases.list()).find(item => item.id === opened.id)?.attention?.nextDecisionId, plan.id);
  assert.equal((await gated.cases.cockpit(null)).queuedActionsCount, 1);
  assert.equal(afterGate.required, true);
  assert.equal(afterGate.blocked, false);
  assert.equal(afterGate.verdict, 'changes_requested');
  assert.equal(afterGate.summary, 'Missing authorization check in plan.');
  assert.deepEqual(afterGate.findings, ['Declare requireRole on the new export route.', 'Add tenant isolation test.']);

  // Verify the HTTP route exposes the plan review gate to auditors.
  const routeRes = await api.inject({ method: 'GET', url: `/api/actions/${plan.id}/review-gate` }, 'auditor');
  assert.equal(routeRes.statusCode, 200, routeRes.body);
  const routeGate = routeRes.json<PlanReviewGate>();
  assert.equal(routeGate.verdict, 'changes_requested');
  assert.equal(routeGate.findings.length, 2);

  // Verify pipelineEventOf derives plan.reviewed with verdict from the executed plan.review audit entry.
  const auditEntries = await api.auditEntries();
  const reviewExecuted = auditEntries.find(
    (entry) => entry.eventType === 'action.executed' && entry.subject.type === 'action' && entry.subject.id === afterGate.reviewActionId,
  );
  assert.ok(reviewExecuted);
  const derived = await pipelineEventOf(context.pool, reviewExecuted);
  assert.equal(derived?.name, 'plan.reviewed');
  assert.deepEqual(derived?.attributes, { agent: 'reviewer', verdict: 'changes_requested' });

  // Human can now decide (even override with a comment, or reject).
  const decided = await gated.actions.decide(plan.id, { revision: plan.revision,
    approve: true,
    by: { type: 'human', id: 'approver' },
    comment: 'Will require auth guard in implementer review.',
  });
  assert.equal(decided.status, 'approved');
  assert.equal((await api.verify()).ok, true);
});

test('a material amendment invalidates earlier decisions and triggers exactly one fresh plan review', async () => {
  const { id: caseId } = await api.openCase('Revision check');
  const planner = await api.registerAgent('planner');
  const reviewer = await api.registerAgent('reviewer');
  const plan = await api.propose(planner, caseId, {
    type: 'plan.propose', target: { case: 'export' }, payload: { summary: 'Export', plan: 'Export all rows' },
  });
  const review = await api.propose(reviewer, caseId, {
    type: 'plan.review', target: { case: 'export', planActionId: plan.id, planRevision: plan.revision },
    payload: { verdict: 'approve', summary: 'Reviewed first version' },
  });
  await context.services.execution.drain();
  assert.equal((await context.services.planReviewGate(plan.id)).reviewActionId, review.id);
  const amended = await context.services.actions.amend(plan.id, {
    payload: { ...plan.payload, plan: 'Export selected rows only' }, by: { type: 'human', id: 'approver' },
  });
  assert.equal(amended.revision, 2);
  assert.equal((await context.services.planReviewGate(plan.id)).reviewActionId, null);
  const events = await Promise.all((await api.auditEntries()).filter(entry => entry.subject.id === plan.id)
    .map(entry => pipelineEventOf(context.pool, entry)));
  assert.equal(events.filter(event => event?.name === 'action.queued').length, 1);
  assert.equal((await context.services.actions.get(review.id)).payload.summary, 'Reviewed first version');
  for (const payload of [{}, { revision: plan.revision }]) {
    const res = await api.inject({ method: 'POST', url: `/api/actions/${plan.id}/approve`, payload }, 'admin');
    assert.equal(res.statusCode, 409, res.body);
  }
  assert.equal((await context.services.actions.get(plan.id)).status, 'queued');

  const longCase = createServices(context.pool, fixedPolicy({ ...context.policy, budgets: [] }));
  for (let index = 0; index < 500; index++) {
    await longCase.actions.propose({
      caseId, agentId: 'planner', type: 'mail.send', target: { to: 'test@example.com' },
      payload: { subject: 'Test ' + index, body: 'Synthetic message' }, reason: 'Long case fixture',
    });
  }
  const current = await api.propose(reviewer, caseId, {
    type: 'plan.review', target: { case: 'export', planActionId: plan.id, planRevision: amended.revision },
    payload: { verdict: 'approve', summary: 'Reviewed selected rows' },
  });
  await context.services.execution.drain();
  assert.equal((await context.services.planReviewGate(plan.id)).reviewActionId, current.id);
  assert.equal((await context.services.actions.get(review.id)).payload.summary, 'Reviewed first version');
});
