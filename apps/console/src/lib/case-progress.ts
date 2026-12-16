import type { Action, AgentRun, CaseSummary, ExternalRunSummary, ManagedRunSummary, PullRequestWithEvents } from '@trimtab/core';
import { isExternalRunActive, isMergeType, isRunActive, TRIAGE_CLOSE } from '@trimtab/core/domain';

export type StageState = 'done' | 'current' | 'blocked' | 'upcoming';

export interface ProcessStage {
  id: string;
  label: string;
  state: StageState;
  /** True when a confirmed worker is actively running in this stage right now. */
  active?: boolean;
}

export interface CaseTakeaway {
  tone: 'action' | 'working' | 'blocked' | 'done' | 'idle';
  headline: string;
  detail: string | null;
}

/** Human-friendly label for an action type in headlines and cards. */
export function humanActionTitle(type: string): string {
  switch (type) {
    case 'pr.merge':
    case 'github.pr.merge':
      return 'Merge pull request';
    case 'pr.open':
    case 'github.pr.publish':
      return 'Publish pull request';
    case 'github.pr.revise':
      return 'Push pull request revision';
    case 'pr.review':
      return 'Review pull request';
    case 'pr.comment':
      return 'Comment on pull request';
    case 'plan.propose':
      return 'Approve implementation plan';
    case 'plan.review':
      return 'Review implementation plan';
    case 'clickup.triage.candidate':
      return 'Approve for agent implementation';
    case 'clickup.triage.queue':
      return 'Queue for agent implementation';
    case 'clickup.triage.reply':
      return 'Post triage reply on ticket';
    case TRIAGE_CLOSE:
      return 'Close linked ticket';
    case 'mail.send':
      return 'Send email';
    case 'mail.draft':
      return 'Save email draft';
    case 'policy.change':
      return 'Activate policy change';
    case 'worker.stop':
      return 'Stop worker at safe checkpoint';
    case 'worker.release_lock':
      return 'Release source lock';
    case 'deploy.staging':
    case 'deployment.promote':
      return 'Deploy to staging';
    case 'deploy.production':
      return 'Deploy to production';
    case 'deployment.rollback':
      return 'Roll back deployment';
    default:
      return type;
  }
}

/**
 * Computes a compact development-process rail from durable case evidence (actions, PRs, runs, delivery).
 * Keeps policy-change cases on a 2-step rail and omits unused steps (like Plan) when a ticket went straight to code.
 */
export function caseLifecycle(input: {
  source: string | null;
  status: 'open' | 'closed';
  actions: readonly Action[];
  pulls: readonly PullRequestWithEvents[];
  activity: Activity;
  stale: boolean;
}): ProcessStage[] {
  const { source, status, actions, pulls, activity, stale } = input;
  const isPolicy = source === 'policy' || (actions.length > 0 && actions.every(a => a.type === 'policy.change' || a.type === 'policy.change.undo'));
  if (isPolicy) {
    const applied = actions.some(a => a.type === 'policy.change' && a.status === 'executed');
    const failed = actions.some(a => a.type === 'policy.change' && (a.status === 'failed' || a.status === 'rejected'));
    return [
      { id: 'proposal', label: 'Proposal', state: applied ? 'done' : failed ? 'blocked' : 'current' },
      { id: 'applied', label: 'Active policy', state: applied ? 'done' : 'upcoming' },
    ];
  }

  const hasPlan = actions.some(a => a.type === 'plan.propose' || a.type === 'plan.review');
  const hasTriageAction = actions.some(a => a.type.startsWith('clickup.triage.') || a.type === 'ticket.create');
  const triageDone = actions.some(a => (a.type.startsWith('clickup.triage.') || a.type === 'ticket.create') && a.status === 'executed');
  const triageQueued = actions.some(a => a.type.startsWith('clickup.triage.') && a.status === 'queued');
  const planDone = actions.some(a => a.type === 'plan.propose' && a.status === 'executed');
  const planQueued = actions.some(a => a.type === 'plan.propose' && a.status === 'queued');
  const planBlocked = actions.some(a => a.type === 'plan.propose' && a.status === 'queued' && a.decisionHold);

  const openPull = pulls.find(pr => pr.state === 'open') ?? null;
  const mergedPull = pulls.find(pr => pr.state === 'merged' || pr.mergeConfirmed) ?? null;
  const closedPull = !openPull && !mergedPull ? pulls.find(pr => pr.state === 'closed') ?? null : null;
  const hasPull = Boolean(openPull || mergedPull || closedPull);
  const queuedMerge = actions.find(a => isMergeType(a.type) && a.status === 'queued') ?? null;
  const merged = Boolean(mergedPull || activity.delivery?.merged || actions.some(a => isMergeType(a.type) && a.status === 'executed'));
  const delivered = activity.delivery?.events.at(-1)?.stage === 'delivered';
  const releaseFailed = activity.delivery?.events.at(-1)?.stage === 'failed';
  const steps = runningSteps(activity, stale);
  const triagingNow = steps.some(s => s.label === 'Triaging');
  const planningNow = steps.some(s => s.label === 'Planning');
  const implementingNow = steps.some(s => s.label === 'Editing' || s.label === 'Verifying' || s.label === 'Publishing' || s.label === 'Running' || (!hasPlan && s.label === 'Planning'));
  const reviewingNow = steps.some(s => s.label === 'Reviewing');
  const closingNow = steps.some(s => s.label === 'Closing');
  const reviewStalled = Boolean(
    openPull?.reviewGate?.stalled || queuedMerge?.decisionHold?.stalled,
  );
  const reviewPending = Boolean(
    openPull && (openPull.reviewGate?.blocked || queuedMerge?.decisionHold?.kind === 'review'),
  );
  const changesRequested = Boolean(activity.changesRequested);
  const reviewPassed = Boolean(
    merged || (openPull && !openPull.reviewGate?.blocked && !changesRequested && queuedMerge && !queuedMerge.decisionHold),
  );

  const stages: ProcessStage[] = [];
  if (hasTriageAction || !hasPull) {
    stages.push({
      id: 'triage',
      label: 'Triage',
      state: triagingNow ? 'current' : status === 'closed' || triageDone || hasPull || hasPlan ? 'done' : triageQueued ? 'current' : 'current',
      ...(triagingNow ? { active: true } : {}),
    });
  }
  if (hasPlan) {
    stages.push({
      id: 'plan',
      label: 'Plan',
      state: planningNow ? 'current' : status === 'closed' || planDone || hasPull ? 'done' : planBlocked ? 'blocked' : planQueued ? 'current' : 'upcoming',
      ...(planningNow ? { active: true } : {}),
    });
  }

  let implState: StageState = 'upcoming';
  if (status === 'closed' || merged) implState = 'done';
  else if (changesRequested || implementingNow) implState = 'current';
  else if (hasPull) implState = 'done';
  else if (triageDone || planDone) implState = 'current';
  stages.push({ id: 'implement', label: 'Implement', state: implState, ...(implementingNow ? { active: true } : {}) });

  let reviewState: StageState = 'upcoming';
  if (status === 'closed' || reviewPassed) reviewState = 'done';
  else if (reviewingNow) reviewState = 'current';
  else if (reviewStalled) reviewState = 'blocked';
  else if (changesRequested) reviewState = 'blocked';
  else if (reviewPending) reviewState = 'current';
  else if (closedPull) reviewState = 'blocked';
  stages.push({ id: 'review', label: 'Review', state: reviewState, ...(reviewingNow ? { active: true } : {}) });

  let mergeState: StageState = 'upcoming';
  if (status === 'closed' || merged) mergeState = 'done';
  else if (queuedMerge && !queuedMerge.decisionHold) mergeState = 'current';
  else if (queuedMerge?.decisionHold?.kind === 'stale' || queuedMerge?.decisionHold?.kind === 'blocked') mergeState = 'blocked';
  stages.push({ id: 'merge', label: 'Merge', state: mergeState });

  let doneState: StageState = 'upcoming';
  if (status === 'closed' || delivered) doneState = 'done';
  else if (releaseFailed) doneState = 'blocked';
  else if (closingNow || (merged && activity.delivery?.separate)) doneState = 'current';
  stages.push({ id: 'done', label: activity.delivery?.separate ? 'Release' : 'Done', state: doneState, ...(closingNow ? { active: true } : {}) });

  return stages;
}

/** Answers in plain language why this case needs attention (or confirms nothing is needed right now). */
export function caseTakeaway(input: {
  status: 'open' | 'closed';
  resolutionReason?: string | null;
  ready: readonly Action[];
  queued: readonly Action[];
  pulls: readonly PullRequestWithEvents[];
  activity: Activity;
  stale: boolean;
  mayDecide: boolean;
}): CaseTakeaway {
  const { status, resolutionReason, ready, queued, pulls, activity, stale, mayDecide } = input;
  if (status === 'closed') {
    return { tone: 'done', headline: 'Case closed', detail: resolutionReason ?? 'No further action needed.' };
  }
  const release = activity.delivery?.events.at(-1);
  if (release?.stage === 'failed') {
    return {
      tone: 'blocked',
      headline: 'Deployment failed',
      detail: 'Check release evidence and open a recovery incident to restore the previous artifact.',
    };
  }
  const steps = runningSteps(activity, stale);
  if (ready.length > 0) {
    const first = ready[0]!;
    const label = humanActionTitle(first.type);
    const count = ready.length > 1 ? ` (+${ready.length - 1} more)` : '';
    return {
      tone: 'action',
      headline: mayDecide ? `Decision needed: ${label}${count}` : `Waiting for approver: ${label}${count}`,
      detail: mayDecide
        ? 'Review the details below and choose an option to clear this from your inbox.'
        : 'You have read-only access on this case.',
    };
  }
  const stalledHold = queued.find(a => a.decisionHold?.kind === 'review' && a.decisionHold.stalled)?.decisionHold
    ?? pulls.find(pr => pr.state === 'open' && pr.reviewGate?.stalled)?.reviewGate;
  if (stalledHold) {
    return {
      tone: 'blocked',
      headline: 'Automated review ended without a verdict',
      detail: 'Merging is held until a verdict is recorded — you can still request changes or reject below, or inspect the reviewer run.',
    };
  }
  if (activity.unconfirmedCallback) {
    return {
      tone: 'blocked',
      headline: 'Workflow handoff failed — nothing is running',
      detail: `Trimtab could not confirm delivery of your decision on ${humanActionTitle(activity.unconfirmedCallback.actionType).toLowerCase()} to n8n (the waiting workflow may have timed out).`,
    };
  }
  if (activity.changesRequested) {
    const activeWork = steps.some(s => s.label === 'Editing' || s.label === 'Planning' || s.label === 'Verifying' || s.label === 'Publishing');
    const automatedOnly = pulls.some(pr => pr.state === 'open' && !pr.changesRequested && pr.reviewStatus === 'changes_requested');
    return {
      tone: activeWork ? 'working' : 'idle',
      headline: activeWork
        ? 'Revising pull request'
        : automatedOnly
          ? 'Automated review requested changes'
          : 'Changes requested — waiting for a revised commit',
      detail: activeWork
        ? 'An implementer is working on the requested changes. Once pushed, review will resume automatically.'
        : automatedOnly
          ? 'Start the implementer to address the findings, or inspect the pull request below and approve this commit to override.'
          : 'Nothing needed from you once a revision starts; if no external worker picked it up, start Trimtab’s implementer directly.',
    };
  }
  const reviewHold = queued.find(a => a.decisionHold?.kind === 'review')?.decisionHold;
  if (reviewHold || pulls.some(pr => pr.state === 'open' && pr.reviewGate?.blocked)) {
    const activeReview = steps.some(s => s.label === 'Reviewing') || pulls.some(pr => pr.reviewGate?.reviewerActive);
    return {
      tone: 'working',
      headline: activeReview ? 'Automated review is running' : 'Waiting for automated review',
      detail: activeReview
        ? 'Nothing needed from you yet. Once review finishes, this will appear in your inbox.'
        : 'Merging waits for a verdict on the current commit. You can still request changes or reject below.',
    };
  }
  const otherHold = queued.find(a => a.decisionHold)?.decisionHold;
  if (otherHold) {
    return { tone: 'blocked', headline: 'Decision on hold', detail: otherHold.reason };
  }
  if (queued.length > 0) {
    return {
      tone: 'idle',
      headline: 'Waiting for another approver',
      detail: 'Another eligible approver needs to complete this decision.',
    };
  }
  if (steps.length > 0) {
    const labels = [...new Set(steps.map(s => s.label))].join(', ');
    return {
      tone: 'working',
      headline: `Work in progress (${labels})`,
      detail: 'Nothing needed from you right now. Live status updates automatically.',
    };
  }
  if (activity.delivery?.merged || pulls.some(pr => pr.state === 'merged' || pr.mergeConfirmed)) {
    const pr = pulls.find(p => p.state === 'merged' || p.mergeConfirmed);
    return {
      tone: 'done',
      headline: pr ? `PR #${pr.number} merged` : 'Pull request merged',
      detail: activity.delivery?.separate ? 'Follow deployment status under Release progress.' : 'No pending decisions on this case.',
    };
  }
  if (activity.failedCount > 0) {
    return {
      tone: 'blocked',
      headline: 'An action failed',
      detail: 'Inspect the failure under Actions & Undo before deciding next steps.',
    };
  }
  const openPull = pulls.find(pr => pr.state === 'open' && !pr.mergeConfirmed);
  if (openPull && openPull.headSha && !openPull.reviewGate?.blocked && !activity.changesRequested && !queued.some(a => isMergeType(a.type))) {
    return {
      tone: 'action',
      headline: `PR #${openPull.number} ready — no merge queued`,
      detail: mayDecide
        ? 'Queue a merge proposal when you are ready to approve and merge this commit.'
        : 'Waiting for an approver to queue the merge proposal.',
    };
  }
  return {
    tone: 'idle',
    headline: 'No decision needed right now',
    detail: 'No active runs or pending approvals on this case.',
  };
}

export type Activity = Pick<CaseSummary, 'status' | 'queuedCount' | 'failedCount' | 'latestRun' |
  'pipelinePaused' | 'heldSteps' | 'externalRuns' | 'stage' | 'delivery' | 'attention' |
  'ticket' | 'ticketClose' | 'ticketIssue' | 'unconfirmedCallback' | 'resolution' | 'decisionHolds' | 'changesRequested'> & { id?: string; requestRevision?: number };

export function ticketMismatch(item: Pick<Activity, 'status' | 'ticket' | 'requestRevision'>) {
  return !!item.ticket && (item.ticket.terminal !== (item.status === 'closed') ||
    item.ticket.requestRevision !== (item.requestRevision ?? 1));
}

export function staleObservation(timestamp: string, now = Date.now()) {
  return !Number.isFinite(Date.parse(timestamp)) || now - Date.parse(timestamp) >= 300_000;
}

/** A reservation, queue or declared wait still prevents duplicate work. Only confirmed work moves. */
export function runningStep(run: ExternalRunSummary | AgentRun | ManagedRunSummary, stale: boolean) {
  if (stale || run.status !== 'running') return null;
  const external = 'reportedAgent' in run;
  if (external) {
    const stop = run.control?.stop?.state;
    if (run.superseded || contactLost(run) || (stop && stop !== 'declined')) return null;
  } else if (run.runnerState !== 'tracking') return null;
  const stage = 'stage' in run && run.stage;
  const workflow = external && !run.reportedAgent;
  const name = stage ? stage.toLowerCase().trim() : '';
  const [icon, label]: ['scan' | 'pencil' | 'checks' | 'arrow' | 'arc', string] = /^(triage|triaging)$/.test(name) ? ['scan', 'Triaging']
    : /^(review|reviewing|reviewer)$/.test(name) ? ['scan', 'Reviewing']
    : /^(plan|planning|planner)$/.test(name) ? ['pencil', 'Planning']
    : /^(edit|editing|implementation|implementer)$/.test(name) ? ['pencil', 'Editing']
    : /^(verifying|verification|checks|testing)$/.test(name) ? ['checks', 'Verifying']
    : /^(publish|publishing|publication)$/.test(name) ? ['arrow', 'Publishing']
    : /^(close|closing|closure)$/.test(name) ? ['arrow', 'Closing']
    : ['arc', stage || 'Running'];
  return { id: run.id, icon, label, workflow };
}

export function runningSteps(item: Activity, stale: boolean, now = Date.now()) {
  if (stale || item.status === 'closed') return [];
  const runs = [...(item.latestRun ? [item.latestRun] : []), ...(item.externalRuns ?? [])];
  const steps = runs.map(run => runningStep(run, stale)).filter(step => step !== null);
  const close = item.ticketClose;
  if (close?.status === 'executing' && !close.uncertain && now - Date.parse(close.updatedAt) < 60_000) {
    steps.push({ id: 'ticket-close', icon: 'arrow', label: 'Closing', workflow: false });
  }
  return steps;
}

/** Stable partition keeps the existing order within running work and within the remaining cases. */
export function runningFirst(cases: CaseSummary[]) {
  const running = new Set(cases.filter(item => runningSteps(item, false).length));
  cases.sort((a, b) => Number(running.has(b)) - Number(running.has(a)));
}

export function hasPause(item: Activity) {
  return item.pipelinePaused || !!item.heldSteps?.length;
}

/** Four missed 15-second worker confirmations. A declared wait has no heartbeat deadline. */
export function contactLost(run: ExternalRunSummary, now = Date.now()) {
  const last = Date.parse(run.lastConfirmedAt);
  return run.status === 'running' && (!Number.isFinite(last) || now - last >= 60_000);
}

export function elapsed(start: string, end?: string, now = Date.now()) {
  const seconds = Math.max(0, Math.floor(((end ? Date.parse(end) : now) - Date.parse(start)) / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

export function activeCount(item: Activity) {
  return Number(item.status === 'open' && item.ticketClose?.status === 'executing') +
    (item.latestRun && isRunActive(item.latestRun.status) ? 1 : 0) +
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
  if (item.ticketIssue || ticketMismatch(item) || item.ticketClose?.uncertain) return 4;
  if (item.unconfirmedCallback) return 3;
  if (item.status === 'open' && item.ticketClose?.status === 'rejected') return 2;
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
  if (ticketMismatch(item)) hints.push(item.status === 'closed' ? 'Check ClickUp and review reopening this case.' : 'Review the linked ticket before continuing.');
  else if (item.status === 'closed') hints.push(item.resolution?.reason ?? 'Closed');
  else if (item.ticketIssue) hints.push('Review the linked ticket before continuing.');
  else if (item.ticketClose?.uncertain) hints.push('Closure unconfirmed · Check ClickUp before retrying.');
  else if (item.ticketClose?.status === 'queued') hints.push('Already implemented · Review ticket closure.');
  else if (item.ticketClose?.status === 'approved') hints.push('Ticket closure approved · Awaiting execution.');
  else if (item.ticketClose?.status === 'executing') hints.push('Closing ticket · Awaiting confirmation.');
  else if (item.ticketClose?.status === 'rejected') hints.push('Ticket closure rejected · Review the decision.');
  else if (item.ticketClose?.status === 'executed') hints.push('Ticket closure unverified · Check the execution.');
  else if (item.unconfirmedCallback) hints.push('Workflow handoff failed · Start Trimtab’s implementer or check n8n.');
  else if (item.changesRequested) hints.push('Waiting for a revised commit.');
  else if (item.decisionHolds?.length) hints.push(...new Set(item.decisionHolds.map(hold => hold.reason)));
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
    stage: showManagedResult && !item.changesRequested && !item.decisionHolds?.length ? item.stage : null,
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
