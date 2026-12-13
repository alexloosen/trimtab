import type { AgentRun, CaseSummary } from '@trimtab/core';

type Progress = Pick<CaseSummary, 'status' | 'queuedCount' | 'failedCount' | 'pipelinePaused'> & {
  latestRun: Pick<AgentRun, 'agentId' | 'status'> | null;
};

export function caseProgress({ status, queuedCount, failedCount, latestRun, pipelinePaused }: Progress): string {
  if (status === 'closed') return 'Closed · No further work scheduled.';
  if (pipelinePaused) return 'Pipeline paused · An operator must review before resuming automation.';
  if (queuedCount) return 'Waiting for review · Check pending decisions and reviewer requirements.';
  if (latestRun?.status === 'running') return `${latestRun.agentId} is running · Follow the run for updates.`;
  if (latestRun?.status === 'queued') return `${latestRun.agentId} is waiting for a worker.`;
  if (latestRun && latestRun.status !== 'succeeded') return `${latestRun.agentId} stopped (${latestRun.status}) · Inspect the run before retrying.`;
  if (failedCount) return 'An action failed · Check its outcome before retrying.';
  if (latestRun) return `${latestRun.agentId} finished · Review the result.`;
  return 'Open · Check the brief and choose the next step.';
}
