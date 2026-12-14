import { canonicalize } from './canonical-json.ts';
import { ConflictError } from './errors.ts';

export const EXTERNAL_RUN_STATUSES = ['running', 'waiting', 'succeeded', 'failed', 'cancelled', 'skipped'] as const;
export type ExternalRunStatus = (typeof EXTERNAL_RUN_STATUSES)[number];

/** A worker's observation at selection time. It confers no authority over the ticket. */
export type StepSource = {
  scheduler: string;
  trigger: 'schedule' | 'manual' | 'unknown';
  intervalMinutes: number;
  worker: string;
  queue: string;
  requiredLabel?: string;
  excludedLabels: string[];
};

export type StepSelection = {
  step: string;
  candidates: { externalRef: string; requestRevision: number }[];
};

export interface StepClaimRequest {
  step: string;
  requestRevision: number;
  executionId: string;
  attempt: number;
  workflowId?: string;
  source?: StepSource;
}

export type StepClaimResult =
  | { outcome: 'start'; externalRunId: string }
  | { outcome: 'already_running' | 'already_completed' | 'needs_reconciliation' };

export type StepClaim = Pick<StepClaimRequest, 'step' | 'requestRevision'> & { outcome: StepClaimResult['outcome'] };

export interface PreviousStep {
  requestRevision: number;
  status: ExternalRunStatus;
  merged: boolean;
  written?: boolean;
  hasUnresolvedAction: boolean;
}

/** A new execution is never permission to repeat work. Only the source can advance the request. */
export function stepClaimOutcome(requestRevision: number, previous?: PreviousStep): StepClaimResult['outcome'] {
  if (!previous) return 'start';
  if (requestRevision < previous.requestRevision) return 'needs_reconciliation';
  if (requestRevision === previous.requestRevision) {
    if (previous.merged || previous.written) return 'already_completed';
    return isExternalRunActive(previous.status) ? 'already_running' : 'needs_reconciliation';
  }
  // A new request must not race unfinished work, including a proposal that outlived its workflow.
  const stopped = previous.status === 'failed' || previous.status === 'cancelled';
  return previous.merged || previous.written || (stopped && !previous.hasUnresolvedAction) ? 'start' : 'needs_reconciliation';
}

/** Worker observations only. Missing measurements are unknown, including cost. */
export type ExternalRunDetails = {
  workflowId?: string;
  runtime?: string;
  model?: string;
  durationMs?: number;
  costUsd?: number;
  summary?: string;
};

/** Each report is a complete snapshot. A workflow alone cannot confirm an agent's identity. */
export interface ExternalRunReport {
  executionId: string;
  attempt: number;
  sequence: number;
  status: ExternalRunStatus;
  reportedAgent?: string;
  stage?: string;
  skipReason?: string;
  details?: ExternalRunDetails;
}

export interface ExternalRun {
  id: string;
  caseId: string;
  reporterId: string;
  executionId: string;
  attempt: number;
  sequence: number;
  status: ExternalRunStatus;
  reportedAgent: string | null;
  stage: string | null;
  skipReason: string | null;
  claim?: StepClaim;
  superseded?: boolean;
  details?: ExternalRunDetails;
  executionUrl?: string;
  actionIds: string[];
  verificationIds: string[];
  /** Receipt of the workflow start. A standalone skip has no start. */
  startedAt: string | null;
  lastConfirmedAt: string;
}

export function isExternalRunActive(status: ExternalRunStatus): boolean {
  return status === 'running' || status === 'waiting';
}

/** Compare under the execution lock. A retry or late observation must never refresh the clock. */
export function acceptsExternalReport(previous: ExternalRun | undefined, report: ExternalRunReport): boolean {
  if (!previous || report.attempt > previous.attempt) {
    if (previous && isExternalRunActive(previous.status)) {
      throw new ConflictError('The previous attempt has no reported outcome');
    }
    if (report.sequence !== 1 || (report.status !== 'running' && report.status !== 'skipped')) {
      throw new ConflictError('Start each attempt with sequence 1 and status running or skipped');
    }
    return true;
  }
  if (report.attempt < previous.attempt || report.sequence < previous.sequence) return false;
  if (report.sequence === previous.sequence) {
    if (report.status !== previous.status || (report.reportedAgent ?? null) !== previous.reportedAgent ||
        (report.stage ?? null) !== previous.stage || (report.skipReason ?? null) !== previous.skipReason ||
        canonicalize(report.details ?? {}) !== canonicalize(previous.details ?? {})) {
      throw new ConflictError('This sequence already has a different report');
    }
    return false;
  }
  if (!isExternalRunActive(previous.status)) throw new ConflictError('This attempt has already ended');
  if (previous.details?.workflowId && previous.details.workflowId !== report.details?.workflowId) {
    throw new ConflictError('This attempt belongs to another workflow');
  }
  return true;
}
