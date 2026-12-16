import type { Actor } from './domain.ts';
import type { StepOutlook, StepSource } from './external-runs.ts';

export const CASE_HISTORY_KINDS = [
  'case.opened', 'case.closed', 'case.reopened', 'case.restarted', 'case.note', 'pipeline.paused', 'pipeline.resumed',
  'agent.run_started', 'agent.run_finished', 'external_run.reported', 'external_run.reconciled',
  'external_step.held', 'external_step.resumed', 'action.proposed',
  'worker_command.requested', 'worker_command.acknowledged', 'worker_command.confirmed', 'worker_command.declined',
  'worker_command.unconfirmed',
  'action.approved', 'action.rejected', 'action.approval_recorded', 'action.amended',
  'action.executed', 'action.failed', 'pull_request.review', 'pull_request.comment', 'pull_request.merged',
] as const;

/** A display projection of the audit log. The actor is authenticated, the agent name may be reported. */
export interface CaseHistoryEvent {
  seq: number;
  at: string;
  kind: typeof CASE_HISTORY_KINDS[number];
  actor: Actor;
  subjectId: string;
  agent: string | null;
  stage: string | null;
  status: string | null;
  revision: number | null;
  comment: string | null;
  step: string | null;
  requestRevision?: number | null;
  source?: StepSource | null;
  externalRunId?: string | null;
  runtime?: string | null;
  model?: string | null;
  executionUrl?: string;
  verdict: string | null;
  mode: string | null;
  executionId: string | null;
  workflowId: string | null;
  attempt: number | null;
  connection: string | null;
}

export interface StepControl {
  step: string;
  held: boolean;
  version: number;
  reason: string | null;
  /** Friendly name of a guided connection. Custom claim clients use the step name. */
  name?: string;
}

export type ChangeStepControl = Omit<StepControl, 'reason'> & { reason: string };

export interface CaseHistory {
  events: CaseHistoryEvent[];
  steps: StepControl[];
  outlook?: StepOutlook[];
}
