import { ConflictError, type Action, type PlanReviewGate, type RiskTier } from '@trimtab/core';
import { getAction, listActions, type Pool } from '@trimtab/db';
import { rulesFor, type Pipeline } from '@trimtab/pipeline';

export interface PlanReviewGatePolicy {
  /** Whether this tenant's active pipeline triggers automated reviewer runs for a queued plan at `tier`. */
  automatedPlanReviewEnabled: (tier: RiskTier | null) => boolean;
  /** Whether a `reviewer` agent run is currently queued or running on the case. */
  hasActiveReviewer: (caseId: string) => Promise<boolean>;
}

/**
 * Checks whether a pipeline has a rule that launches the `reviewer` role when a `plan.propose`
 * action queues at the given risk tier.
 */
export function automatedPlanReviewEnabled(pipeline: Pipeline | null | undefined, tier: RiskTier | null): boolean {
  if (!pipeline) return false;
  const synthetic = {
    name: 'action.queued' as const,
    caseId: '',
    seq: 0,
    attributes: { type: 'plan.propose', agent: 'planner', tier: tier ?? 'T2' },
  };
  return rulesFor(pipeline, synthetic).some((rule) => rule.run === 'reviewer');
}

function extractFindings(payload: Action['payload']): string[] {
  return Array.isArray(payload.findings)
    ? payload.findings.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
    : [];
}

/**
 * Computes the automated plan-review status for a `plan.propose` action using existing `plan.review`
 * actions on the same case (no extra table needed). Mirrors `PullRequestService.reviewGateFor`.
 */
export async function computePlanReviewGate(
  pool: Pool,
  action: Action,
  policy: PlanReviewGatePolicy,
): Promise<PlanReviewGate> {
  if (action.type !== 'plan.propose') {
    return {
      required: false,
      blocked: false,
      reviewerActive: false,
      verdict: null,
      summary: null,
      findings: [],
      reviewActionId: null,
      reason: null,
    };
  }

  const caseActions = await listActions(pool, { caseId: action.caseId, limit: 500 });
  const latestReview =
    caseActions
      .filter(
        (candidate) =>
          candidate.type === 'plan.review' &&
          candidate.status === 'executed' &&
          candidate.target.planActionId === action.id,
      )
      .at(-1) ?? null;

  const reviewerActive = action.status === 'queued' ? await policy.hasActiveReviewer(action.caseId) : false;
  const required = policy.automatedPlanReviewEnabled(action.riskTier) || reviewerActive;

  const verdict: PlanReviewGate['verdict'] =
    latestReview?.payload.verdict === 'approve' || latestReview?.payload.verdict === 'changes_requested'
      ? latestReview.payload.verdict
      : null;
  const summary = typeof latestReview?.payload.summary === 'string' ? latestReview.payload.summary : null;
  const findings = latestReview ? extractFindings(latestReview.payload) : [];
  const reviewActionId = latestReview?.id ?? null;

  if (action.status !== 'queued') {
    return {
      required,
      blocked: false,
      reviewerActive: false,
      verdict,
      summary,
      findings,
      reviewActionId,
      reason: null,
    };
  }

  if (reviewerActive) {
    return {
      required: true,
      blocked: true,
      reviewerActive: true,
      verdict,
      summary,
      findings,
      reviewActionId,
      reason: 'Automated plan review is currently running. Wait for the reviewer to finish before approving.',
    };
  }

  if (required && !latestReview) {
    return {
      required: true,
      blocked: true,
      reviewerActive: false,
      verdict: null,
      summary: null,
      findings: [],
      reviewActionId: null,
      reason: 'Waiting for automated plan review before human approval.',
    };
  }

  if (verdict === 'changes_requested') {
    return {
      required,
      blocked: false,
      reviewerActive: false,
      verdict,
      summary,
      findings,
      reviewActionId,
      reason: 'Automated plan review requested changes. Review the findings before deciding.',
    };
  }

  return {
    required,
    blocked: false,
    reviewerActive: false,
    verdict,
    summary,
    findings,
    reviewActionId,
    reason: null,
  };
}

/** Loads an action by id and computes its plan-review gate status. */
export async function planReviewGateById(
  pool: Pool,
  actionId: string,
  policy: PlanReviewGatePolicy,
): Promise<PlanReviewGate> {
  const action = await getAction(pool, actionId);
  return computePlanReviewGate(pool, action, policy);
}

/** Throws ConflictError if the queued `plan.propose` is still waiting on automated plan review. */
export async function assertPlanReviewCompleteForApproval(
  pool: Pool,
  action: Action,
  policy: PlanReviewGatePolicy,
): Promise<void> {
  const gate = await computePlanReviewGate(pool, action, policy);
  if (gate.blocked) throw new ConflictError(gate.reason ?? 'Waiting for automated plan review to finish');
}
