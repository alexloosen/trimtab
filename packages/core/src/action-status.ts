import type { ActionStatus } from './domain.ts';

/**
 * proposed → the policy engine decides: approved (auto), queued (needs a human) or rejected.
 * queued   → a human decides.
 * approved → executing → executed | failed.
 * executed → compensated (rollback).
 */
const TRANSITIONS: Readonly<Record<ActionStatus, readonly ActionStatus[]>> = {
  proposed: ['approved', 'queued', 'rejected'],
  queued: ['approved', 'rejected'],
  approved: ['executing'],
  executing: ['executed', 'failed'],
  executed: ['compensated'],
  rejected: [],
  failed: [],
  compensated: [],
};

export function canTransition(from: ActionStatus, to: ActionStatus): boolean {
  return TRANSITIONS[from].includes(to);
}

export function isTerminal(status: ActionStatus): boolean {
  return TRANSITIONS[status].length === 0;
}

export class InvalidTransitionError extends Error {
  readonly from: ActionStatus;
  readonly to: ActionStatus;

  constructor(from: ActionStatus, to: ActionStatus) {
    super(`An action cannot go from "${from}" to "${to}"`);
    this.name = 'InvalidTransitionError';
    this.from = from;
    this.to = to;
  }
}

export function assertTransition(from: ActionStatus, to: ActionStatus): void {
  if (!canTransition(from, to)) throw new InvalidTransitionError(from, to);
}
