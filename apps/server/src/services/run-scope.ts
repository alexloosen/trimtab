import { PermissionError, type AgentRun } from '@trimtab/core';

/**
 * A run token is bound to its run's case (ADR 0010): what such an agent reads or proposes must
 * belong to that case. Agents with a registered token (run outside Trimtab) are not limited.
 * Proposals are checked again in their transaction; this covers reads and opening cases.
 */
export function assertRunScope(run: AgentRun | null, caseId: string): void {
  if (run && run.caseId !== caseId) throw new PermissionError('This run works on its own case only');
}

/** Runs work on the case they were started for; new cases come from mail or people. */
export function assertMayOpenCase(run: AgentRun | null): void {
  if (run) throw new PermissionError('An agent run cannot open cases: it works on the case it was started for');
}
