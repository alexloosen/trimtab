import type { CaseSummary, ExternalRunSummary, ManagedRunSummary } from '@trimtab/core';
import { isExternalRunActive, isRunActive } from '@trimtab/core/domain';

export type Activity = Pick<CaseSummary, 'status' | 'queuedCount' | 'failedCount' | 'latestRun' |
  'pipelinePaused' | 'heldSteps' | 'externalRuns' | 'stage' | 'delivery' | 'attention'> & { id?: string };

export function hasPause(item: Activity) {
  return item.pipelinePaused || !!item.heldSteps?.length;
}

/** Four missed 15-second worker confirmations. A declared wait has no heartbeat deadline. */
export function contactLost(run: ExternalRunSummary, now = Date.now()) {
  return run.status === 'running' && now - Date.parse(run.lastConfirmedAt) >= 60_000;
}

export function elapsed(start: string, end?: string, now = Date.now()) {
  const seconds = Math.max(0, Math.floor(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function activeCount(item: Activity) {
  return (item.latestRun && isRunActive(item.latestRun.status) ? 1 : 0) +
    (item.externalRuns ?? []).filter(run => !run.superseded && isExternalRunActive(run.status)).length;
}

/** Two workers may legitimately collaborate. Compare reported roles and explicit claims, never workflow names. */
export function overlap(item: Activity) {
  const active = (item.externalRuns ?? []).filter(run => !run.superseded && isExternalRunActive(run.status));
  const managed = item.latestRun && isRunActive(item.latestRun.status) ? item.latestRun : null;
  if (active.length + Number(!!managed) < 2) return null;
  const roles = [...active.map(run => run.reportedAgent), managed?.agentId].filter((role): role is string => !!role);
  const steps = active.map(run => run.claim?.step).filter((step): step is string => !!step);
  const repeated = (value: string, index: number, all: string[]) => all.indexOf(value) !== index;
  const sameRole = roles.find(repeated);
  const sameStep = steps.find(repeated);
  if (sameStep || (sameRole && sameRole !== 'reviewer')) {
    return { warning: true, text: 'Possible duplicate · ' + (sameStep ?? sameRole) };
  }
  if (roles.includes('reviewer')) return { warning: false, text: 'Parallel review' };
  return { warning: false, text: 'Parallel work · Check responsibilities' };
}

export function attentionPriority(item: Activity) {
  if (item.latestRun?.runnerState === 'unconfirmed' || item.externalRuns?.some(run => !run.superseded && contactLost(run))) return 4;
  if (overlap(item)?.warning || item.attention?.failedChecks || item.delivery?.events.at(-1)?.stage === 'failed') return 3;
  if (item.queuedCount) return 2;
  return caseProgress(item).attention ? 1 : 0;
}

/** Newest first. A skipped poll says nothing about the outcome of an earlier run. */
function currentExternalRuns(runs: ExternalRunSummary[], managed: ManagedRunSummary | null) {
  const active = runs.filter(run => isExternalRunActive(run.status));
  if (active.length || (managed && isRunActive(managed.status))) return active;
  const latest = runs.find(run => run.status !== 'skipped');
  if (!latest || (managed && Date.parse(latest.lastConfirmedAt) < Date.parse(managed.finishedAt ?? managed.createdAt))) return [];
  return [latest];
}

/** Keep run state, decisions and release evidence independent. An old stage belongs to history once another worker starts. */
export function caseProgress(item: Activity) {
  const { latestRun, delivery, pipelinePaused, failedCount, queuedCount } = item;
  const managed = latestRun && isRunActive(latestRun.status) ? latestRun : null;
  const external = currentExternalRuns((item.externalRuns ?? []).filter(run => !run.superseded), latestRun);
  const release = delivery?.events.at(-1);
  const showManagedResult = !external.length && !managed && !delivery?.merged && !release;
  const stopped = showManagedResult && latestRun && latestRun.status !== 'succeeded';
  const hints: string[] = [];
  if (pipelinePaused) hints.push('Pipeline paused · An operator must review before resuming automation.');
  if (item.heldSteps?.length) hints.push('New starts paused · ' + item.heldSteps.join(', '));
  if (failedCount) hints.push('An action failed · Inspect its outcome in Actions & Undo.');
  if (item.status === 'closed') hints.push('Closed');
  else if (!queuedCount && external.some(run => run.status === 'waiting')) {
    hints.push('Check the waiting execution at the source. There is no pending decision here.');
  } else if (!queuedCount && !release && !delivery?.merged && external[0]?.status === 'succeeded') {
    hints.push('Review the result in Runs & Pipeline.');
  } else if (showManagedResult && !queuedCount && !hasPause(item) && !failedCount) {
    if (stopped) hints.push(`${latestRun.agentId} stopped (${latestRun.status}) · Inspect the run before retrying.`);
    else if (latestRun) hints.push(`${latestRun.agentId} finished · Review the result.`);
    else hints.push('Open · Check the brief and choose the next step.');
  }
  const problem = hasPause(item) || failedCount > 0 || external[0]?.status === 'failed' ||
    (stopped && latestRun.status !== 'cancelled');
  const attention = release?.stage === 'failed' || (item.status !== 'closed' && !!problem);
  const awaitingDelivery = !!delivery?.separate && !!delivery.merged &&
    release?.stage !== 'delivered' && release?.stage !== 'rolled_back' && release?.stage !== 'failed';
  return {
    managed, external, hints, attention, awaitingDelivery,
    stage: showManagedResult ? item.stage : null,
    decision: queuedCount ? `${queuedCount} pending ${queuedCount === 1 ? 'decision' : 'decisions'}` : null,
  };
}

export function duplicateWarning(item: Activity, unavailable: boolean): string | undefined {
  if (unavailable) return 'Run status is unavailable. Check for duplicate work before starting another run.';
  if (item.externalRuns.some(run => !run.superseded && contactLost(run))) {
    return 'Contact lost. The worker may still be running. Check the source execution to avoid duplicate work.';
  }
  if (activeCount(item)) return 'Work is already in progress. Starting another run may duplicate it.';
}
