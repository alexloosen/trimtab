import { hasRole, isMergeType, isWorkerAction, TRIAGE_CLOSE, type Action, type Role, type User } from '@trimtab/core/domain';
import { createContext, useContext } from 'react';
import type { TenantRef } from '../api.ts';

/** Whether the user may do what the given role may. The server enforces this; the UI only hides what would fail. */
export function can(user: User, role: Role): boolean {
  return hasRole(user.role, role);
}

export function canWork(user: User, role: Role, repository?: string): boolean {
  if (!user.projects || user.projects.tenantWide) return can(user, role);
  const granted = repository && user.projects.repositories[repository];
  return !!granted && hasRole(granted, role);
}

export const decisionGroups = ['Ready for decision', 'Waiting for review', 'Changes requested', 'On hold', 'Waiting for another approver', 'Read-only'] as const;

export function needsIndependentApprover(user: User, action: Action) {
  return (action.riskTier === 'T3' || action.firstApprovalBy !== undefined) &&
    [action.requestedBy, action.amendment?.by].some(actor => actor?.type === 'human' && actor.id === user.id);
}

export function decisionGroup(user: User, action: Action): typeof decisionGroups[number] {
  if (action.decisionHold?.kind === 'changes_requested') return 'Changes requested';
  if (action.decisionHold && action.decisionHold.kind !== 'review') return 'On hold';
  if (action.decisionHold?.kind === 'review' || action.waitingForReview) return 'Waiting for review';
  if (!canWork(user, 'approver', action.repository)) return 'Read-only';
  if ((action.firstApprovalBy && action.firstApprovalBy === user.id) || needsIndependentApprover(user, action)) {
    return 'Waiting for another approver';
  }
  return 'Ready for decision';
}

export function inInbox(user: User, action: Action) {
  const group = decisionGroup(user, action);
  // Auditors can follow ready decisions. An approver's own queue only contains work they can decide.
  return group === 'Ready for decision' || (group === 'Read-only' && !can(user, 'approver'));
}

/** Source revisions and reviewed targets require a new proposal if their contents change. */
export function canAmendProposal(action: Action) {
  return action.requestedBy === null && !action.decisionHold && !action.waitingForReview &&
    !isMergeType(action.type) && !isWorkerAction(action.type) &&
    ![TRIAGE_CLOSE, 'workflow.write', 'deployment.promote', 'deployment.rollback'].includes(action.type);
}

export interface SessionState {
  user: User;
  gateway: boolean;
  /** The tenant this session works in (ADR 0022). */
  tenant: TenantRef;
  /** Logs out of this tenant only. */
  logout: () => Promise<void>;
  /** Works in another tenant this browser is logged in to. */
  switchTenant: (id: string) => void;
  /** Shows the login for another tenant, keeping this session. */
  addTenant: () => void;
}

export const SessionContext = createContext<SessionState | null>(null);

/** The logged-in user; only valid below the login gate in App. */
export function useSession(): SessionState {
  const session = useContext(SessionContext);
  if (!session) throw new Error('useSession() used outside a logged-in session');
  return session;
}
