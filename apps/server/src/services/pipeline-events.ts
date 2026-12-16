import type { AuditEntry } from '@trimtab/core';
import { getAction, type Pool } from '@trimtab/db';
import type { PipelineEvent, PipelineEventName } from '@trimtab/pipeline';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** Audit events that carry no more than their name and the repository. */
const PULL_REQUEST_EVENTS: Record<string, PipelineEventName> = {
  'pull_request.tracked': 'pr.opened',
  'pull_request.updated': 'pr.updated',
  'pull_request.merged': 'pr.merged',
  'pull_request.closed': 'pr.closed',
};

/** Audit events about an action, named after what happened to it. */
const ACTION_EVENTS: Record<string, PipelineEventName> = {
  'action.executed': 'action.executed',
  'action.rejected': 'action.rejected',
  'action.failed': 'action.failed',
};

/**
 * The pipeline event an audit entry stands for, if any (ADR 0012). Entries without a case, and
 * the pipeline's own entries, are none.
 */
export async function pipelineEventOf(pool: Pool, entry: AuditEntry, allowSimulated = true): Promise<PipelineEvent | null> {
  const { caseId, payload } = entry;
  if (!caseId) return null;
  const event = (name: PipelineEventName, attributes: PipelineEvent['attributes']): PipelineEvent => ({
    name,
    caseId,
    seq: entry.seq,
    attributes,
  });

  const newlyQueued = entry.eventType === 'action.evaluated' && payload.decision === 'queue';
  if ((newlyQueued || entry.eventType === 'action.amended') && entry.subject.type === 'action') {
    const action = await getAction(pool, entry.subject.id);
    if (!newlyQueued && action.type !== 'plan.propose') return null;
    if (action.type === 'plan.propose' && (action.status !== 'queued' || action.revision !== (payload.revision ?? 1))) return null;
    return event('action.queued', { type: action.type, agent: action.agentId, tier: action.riskTier ?? text(payload.tier) });
  }
  const actionEvent =
    ACTION_EVENTS[entry.eventType] ?? (entry.eventType === 'action.evaluated' && payload.decision === 'deny' ? 'action.rejected' : null);
  if (actionEvent && entry.subject.type === 'action') {
    const action = await getAction(pool, entry.subject.id);
    if (actionEvent === 'action.executed' && !allowSimulated && !['plan.propose', 'plan.review'].includes(action.type) &&
        (payload.mode === 'simulated' || action.execution?.result?.simulated === true)) return null;
    if (actionEvent === 'action.executed' && action.type === 'plan.review') {
      if (typeof action.target.planActionId !== 'string' || typeof action.target.planRevision !== 'number') return null;
      const plan = await getAction(pool, action.target.planActionId);
      if (plan.caseId !== caseId || plan.revision !== action.target.planRevision) return null;
      return event('plan.reviewed', { agent: action.agentId, verdict: text(action.payload.verdict) });
    }
    return event(actionEvent, { type: action.type, agent: action.agentId });
  }
  const pullRequestEvent = PULL_REQUEST_EVENTS[entry.eventType];
  if (pullRequestEvent) return event(pullRequestEvent, { repo: text(payload.repo) });

  switch (entry.eventType) {
    case 'delivery.delivered':
      return event('delivery.delivered', { repo: text(payload.repo), environment: text(payload.environment) });
    case 'case.opened':
      return event('case.opened', { source: text(payload.source) });
    case 'message.received':
      return event('message.received', { first: payload.openedCase === true });
    case 'agent.run_finished':
      return event('run.finished', { agent: text(payload.agentId), status: text(payload.status) });
    case 'pull_request.comment': {
      if (payload.verdict === 'changes_requested') {
        return event('pr.reviewed', { repo: text(payload.repo), author: text(payload.author), verdict: payload.verdict });
      }
      const agent = typeof payload.actionId === 'string' ? (await getAction(pool, payload.actionId)).agentId : '';
      return event('pr.commented', { repo: text(payload.repo), author: text(payload.author), fromTrimtab: payload.fromTrimtab === true, agent });
    }
    case 'pull_request.review':
      // The workflow that owns this merge receives the revision through its decision callback.
      if (payload.workflowMergeId) return null;
      return event('pr.reviewed', {
        repo: text(payload.repo),
        author: text(payload.author),
        verdict: text(payload.verdict) || 'commented',
        ...(payload.fromTrimtab !== undefined ? { fromTrimtab: payload.fromTrimtab === true } : {}),
      });
    case 'issue.comment': {
      const agent = typeof payload.actionId === 'string' ? (await getAction(pool, payload.actionId)).agentId : '';
      return event('issue.commented', { repo: text(payload.repo), author: text(payload.author), fromTrimtab: payload.fromTrimtab === true, agent });
    }
    case 'case.note':
      return event('case.noted', { author: text(payload.author) });
    default:
      return null;
  }
}
