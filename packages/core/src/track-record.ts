import type { Action, Actor } from './domain.ts';

/** One of an agent's actions a person decided, with what happened to it afterwards. */
export interface DecidedAction {
  id: string;
  caseId: string;
  type: string;
  status: 'approved' | 'executing' | 'executed' | 'failed' | 'rejected';
  decidedBy: Actor;
  decidedAt: string;
  /** A person changed it before deciding. */
  amended: boolean;
  /** It was carried out and undone afterwards (ADR 0017). */
  undone: boolean;
  /** An incident names it (ADR 0015). */
  inIncident: boolean;
}

/** How a person's decisions on one agent's actions of one type went (ADR 0020). */
export interface TrackRecord {
  agentId: string;
  type: string;
  approvedUnchanged: number;
  amended: number;
  rejected: number;
  failed: number;
  undone: number;
  inIncident: number;
  /** Clean approvals in a row, newest first, since the last amendment, rejection, failure, undo or incident. */
  streak: { count: number; actionIds: string[]; since: string | null };
}

/** Where the trust ramp stands for one agent and type. */
export interface TrustRampState {
  /** Clean approvals in a row it takes, from the policy's trustRamp section; null if the type can't earn trust. */
  after: number | null;
  /** The trust ramp's latest proposal for it, if any, whatever came of it. */
  proposal: Action | null;
}

export type TrackRecordWithRamp = TrackRecord & { ramp: TrustRampState };

/** Approved as proposed, and nothing went wrong with it since. */
export function isClean(action: DecidedAction): boolean {
  return action.status !== 'rejected' && action.status !== 'failed' && !action.amended && !action.undone && !action.inIncident;
}

/**
 * The track record of one agent and type from its decided actions, newest first. The streak only
 * counts actions decided after `notBefore`, e.g. since a person turned down the last proposal to
 * trust them, so a refused proposal comes back only after a new streak.
 */
export function trackRecordOf(agentId: string, type: string, newestFirst: readonly DecidedAction[], notBefore: string | null = null): TrackRecord {
  const ofType = newestFirst.filter((action) => action.type === type);
  const streak: DecidedAction[] = [];
  for (const action of ofType) {
    if ((notBefore !== null && action.decidedAt <= notBefore) || !isClean(action)) break;
    streak.push(action);
  }
  const approved = ofType.filter((action) => action.status !== 'rejected');
  return {
    agentId,
    type,
    approvedUnchanged: approved.filter((action) => !action.amended).length,
    amended: ofType.filter((action) => action.amended).length,
    rejected: ofType.length - approved.length,
    failed: ofType.filter((action) => action.status === 'failed').length,
    undone: ofType.filter((action) => action.undone).length,
    inIncident: ofType.filter((action) => action.inIncident).length,
    streak: { count: streak.length, actionIds: streak.map((action) => action.id), since: streak.at(-1)?.decidedAt ?? null },
  };
}
