/**
 * The case events a pipeline can react to (ADR 0012), with the attributes a rule's `when` can test.
 * Each is derived from an audit entry, so the pipeline sees exactly what the audit log records.
 */

export type AttributeType = 'string' | 'boolean';

export const PIPELINE_EVENTS = {
  /** A case was opened by an agent, a person or mail. */
  'case.opened': { source: 'string' },
  /** A mail arrived in the case; `first` if it opened the case. */
  'message.received': { first: 'boolean' },
  /** An action was queued for human decision. */
  'action.queued': { type: 'string', agent: 'string', tier: 'string' },
  /** An action was carried out. */
  'action.executed': { type: 'string', agent: 'string' },
  /** A person or the policy rejected an action. */
  'action.rejected': { type: 'string', agent: 'string' },
  /** Carrying out an action failed. */
  'action.failed': { type: 'string', agent: 'string' },
  /** An automated review of an implementation plan finished: approve or changes_requested. */
  'plan.reviewed': { agent: 'string', verdict: 'string' },
  /** An agent run ended: succeeded, failed, timed_out, cancelled or interrupted. */
  'run.finished': { agent: 'string', status: 'string' },
  /** A pull request of the case was opened. */
  'pr.opened': { repo: 'string' },
  /** New commits were pushed to an open pull request of the case. */
  'pr.updated': { repo: 'string' },
  /**
   * Someone commented on it. For an agent's pr.comment, `fromTrimtab` and the `agent`; it fires once
   * Trimtab sees the comment on GitHub, so whoever acts on it can read it.
   */
  'pr.commented': { repo: 'string', author: 'string', fromTrimtab: 'boolean', agent: 'string' },
  /** A review was submitted: approved, changes_requested, commented or dismissed. */
  'pr.reviewed': { repo: 'string', author: 'string', verdict: 'string', fromTrimtab: 'boolean' },
  'delivery.delivered': { repo: 'string', environment: 'string' },
  'pr.merged': { repo: 'string' },
  'pr.closed': { repo: 'string' },
  /** Someone commented on a synced GitHub issue. */
  'issue.commented': { repo: 'string', author: 'string', fromTrimtab: 'boolean', agent: 'string' },
  /** A person added a steering note directly on the case. */
  'case.noted': { author: 'string' },
} as const satisfies Record<string, Record<string, AttributeType>>;

export type PipelineEventName = keyof typeof PIPELINE_EVENTS;

export const PIPELINE_EVENT_NAMES = Object.keys(PIPELINE_EVENTS) as PipelineEventName[];

export function isPipelineEventName(name: string): name is PipelineEventName {
  return Object.hasOwn(PIPELINE_EVENTS, name);
}

/** One event on one case, as the engine hands it to the rules. */
export interface PipelineEvent {
  name: PipelineEventName;
  caseId: string;
  /** The audit entry it comes from. */
  seq: number;
  attributes: Record<string, string | boolean>;
}
