import type { Action, AgentRun } from '@trimtab/core';
import { caseReference, commitsIn, githubBranchUrl, isMergeType, isRunActive, shortSha, TRIAGE_CLOSE } from '@trimtab/core/domain';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { api, ApiError, type RunnerInfo } from '../api.ts';
import { ActionCard } from '../components/ActionCard.tsx';
import { AgentRuns } from '../components/AgentRuns.tsx';
import { CaseActivity } from '../components/CaseActivity.tsx';
import { CaseSignals, MotionPreference, SpinnerIcon, TicketStatus } from '../components/CaseSignals.tsx';
import { TicketResolution } from '../components/TicketResolution.tsx';
import { CasePipelineSection } from '../components/CasePipelineSection.tsx';
import { CaseTraceabilityBar } from '../components/CaseTraceabilityBar.tsx';
import { ExecutionHolds } from '../components/ExecutionHolds.tsx';
import { EffectRecovery } from '../components/EffectRecovery.tsx';
import { ExternalRunHistory } from '../components/ExternalActivity.tsx';
import { OpenIncidentDrawer } from '../components/OpenIncidentDrawer.tsx';
import { Conversation } from '../components/Conversation.tsx';
import { PullRequests } from '../components/PullRequests.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { WorkHistory } from '../components/WorkHistory.tsx';
import { StepControls } from '../components/StepControls.tsx';
import { WorkflowRoles } from '../components/WorkflowRoles.tsx';
import { UndoSection } from '../components/UndoSection.tsx';
import { VerificationEvidence } from '../components/VerificationEvidence.tsx';
import { StatusBadge, TierBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { TrashIcon } from '../components/ui/Icons.tsx';
import { ConfirmDialog, Modal } from '../components/ui/Modal.tsx';
import { Switch, Tabs } from '../components/ui/Primitives.tsx';
import { useToast } from '../components/ui/Toast.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { caseLifecycle, caseProgress, caseTakeaway, duplicateWarning, runningSteps, type Activity, type ProcessStage } from '../lib/case-progress.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useOnline, useResource } from '../lib/resource.ts';
import { canWork, decisionGroup, decisionGroups, useSession } from '../lib/session.ts';

type CaseTab = 'overview' | 'actions' | 'runs' | 'timeline';

function ProcessStageRail({ stages }: { stages: readonly ProcessStage[] }) {
  if (!stages.length) return null;
  return (
    <ol className="stage-rail" aria-label="Development progress">
      {stages.map((stage) => (
        <li
          key={stage.id}
          className={`stage-step stage-${stage.state}${stage.active ? ' stage-active' : ''}`}
          aria-current={stage.state === 'current' || stage.state === 'blocked' ? 'step' : undefined}
        >
          {stage.active ? (
            <SpinnerIcon size={13} />
          ) : (
            <span className="stage-dot" aria-hidden="true">
              {stage.state === 'done' ? '✓' : stage.state === 'blocked' ? '!' : ''}
            </span>
          )}
          <span>{stage.label}</span>
        </li>
      ))}
    </ol>
  );
}

function ActionLinksCell({ action }: { action: Action }) {
  const result = action.execution?.result ?? null;
  const links: { label: string; href: string }[] = [];
  if (typeof result?.url === 'string' && /^https?:\/\//.test(result.url)) {
    const label =
      action.type === 'pr.open' || action.type === 'pr.merge'
        ? `PR #${String(result.number ?? action.target.pr ?? '')}`
        : action.type === 'pr.review' || action.type === 'pr.comment'
          ? 'Comment'
          : 'Open';
    links.push({ label, href: result.url });
  }
  for (const commit of commitsIn(result).slice(0, 2)) {
    if (commit.url) links.push({ label: shortSha(commit.sha), href: commit.url });
  }
  if (action.type === 'git.push' && typeof action.target.repo === 'string' && typeof action.target.branch === 'string') {
    links.push({ label: action.target.branch, href: githubBranchUrl(action.target.repo, action.target.branch) });
  }
  if (links.length === 0) return <span className="muted">—</span>;
  return (
    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
      {links.map((link, idx) => (
        <a key={`${link.href}-${idx}`} className="small" href={link.href} target="_blank" rel="noreferrer">
          {link.label} ↗
        </a>
      ))}
    </div>
  );
}

function RestartCaseModal({
  open,
  caseId,
  caseTitle,
  lastRun,
  activeRuns,
  warning,
  pendingRules,
  queued,
  defaultTask,
  runner,
  onRestarted,
  onClose,
}: {
  open: boolean;
  caseId: string;
  caseTitle: string;
  lastRun: AgentRun | undefined;
  activeRuns: AgentRun[];
  warning?: string;
  pendingRules: string[];
  queued: Action[];
  defaultTask: string;
  runner: RunnerInfo | undefined;
  onRestarted: (startedRole: string | null) => void;
  onClose: () => void;
}) {
  const roles = runner?.enabled ? runner.roles : [];
  const initialRole = lastRun && roles.some((r) => r.id === lastRun.agentId) ? lastRun.agentId : (roles[0]?.id ?? '');
  const [agentId, setAgentId] = useState(initialRole);
  const [task, setTask] = useState(lastRun?.task ?? defaultTask);
  const [repo, setRepo] = useState(lastRun?.workspace?.repo ?? '');
  const [clearQueued, setClearQueued] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedRole = roles.find((role) => role.id === agentId) ?? null;
  const repos = runner?.repos ?? [];
  const effectiveRepo = repo || repos[0] || '';
  const needsRepoPicker = Boolean(selectedRole?.workspace && repos.length > 1);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api.restartCase(caseId, {
        clearQueued,
        ...(selectedRole ? { agentId: selectedRole.id, task: task.trim() || defaultTask || caseTitle } : {}),
        ...(selectedRole?.workspace && effectiveRepo ? { repo: effectiveRepo } : {}),
      });
      onRestarted(result.run?.agentId ?? null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title="Restart case"
      subtitle="Stops managed runs, resumes this case’s pipeline and can start a fresh run. External workflows continue."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="restart-case-form" className="button primary" disabled={busy}>
            {busy ? 'Restarting…' : selectedRole ? `Restart & run ${selectedRole.id}` : 'Restart case'}
          </button>
        </>
      }
    >
      <form id="restart-case-form" className="stack" onSubmit={submit}>
        {warning && <p className="callout warn">{warning}</p>}
        <ul>
          <li>Cancel {activeRuns.length} active managed runs{activeRuns.length > 0 && ' · ' + activeRuns.map(run => run.agentId).join(', ')}</li>
          <li>Skip {pendingRules.length} pending trigger{pendingRules.length === 1 ? '' : 's'}{pendingRules.length > 0 && ' · ' + pendingRules.join(', ')}</li>
          <li>{clearQueued ? 'Reject' : 'Keep'} {queued.length} queued actions{queued.length > 0 && ' · ' + queued.map(action => action.type).join(', ')}</li>
        </ul>
        <Switch
          checked={clearQueued}
          onChange={setClearQueued}
          label="Reject queued actions"
          description="Turn this off to keep pending decisions. Restart always skips pending triggers and resumes the case pipeline."
          disabled={busy}
        />

        {roles.length > 0 && (
          <>
            <label className="field">
              <span>Start agent after restart</span>
              <select value={agentId} onChange={(e) => setAgentId(e.target.value)} disabled={busy}>
                <option value="">Reset only (don&apos;t start a run)</option>
                {roles.map((role) => (
                  <option key={role.id} value={role.id}>
                    {role.id} — {role.description}
                  </option>
                ))}
              </select>
            </label>
            {selectedRole && (
              <>
                {needsRepoPicker && (
                  <label className="field">
                    <span>Repository</span>
                    <select value={effectiveRepo} onChange={(e) => setRepo(e.target.value)} disabled={busy}>
                      {repos.map((candidate) => (
                        <option key={candidate} value={candidate}>
                          {candidate}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="field">
                  <span>Task prompt</span>
                  <textarea rows={4} value={task} onChange={(e) => setTask(e.target.value)} disabled={busy} />
                </label>
              </>
            )}
          </>
        )}

        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

function SteeringForm({ caseId, runner, warning, onSaved }: {
  caseId: string; runner: RunnerInfo | undefined; warning?: string; onSaved: () => void;
}) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [startRole, setStartRole] = useState('');
  const [repo, setRepo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const roles = runner?.enabled ? runner.roles : [];
  const selectedRole = roles.find((role) => role.id === startRole) ?? null;
  const repos = runner?.repos ?? [];
  const effectiveRepo = repo || repos[0] || '';
  const needsRepoPicker = Boolean(selectedRole?.workspace && repos.length > 1);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const result = await api.addCaseNote(caseId, {
        text: text.trim(),
        ...(selectedRole ? { startRole: selectedRole.id } : {}),
        ...(selectedRole?.workspace && effectiveRepo ? { repo: effectiveRepo } : {}),
      });
      setText('');
      setStartRole('');
      toast.success(result.run ? `Steering note saved and ${result.run.agentId} run started.` : 'Steering note added to case.');
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card steering-form" onSubmit={submit}>
      <label className="field">
        <span>Add a note{roles.length > 0 && ' or start a managed agent'}</span>
        <textarea
          rows={3}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Record guidance or answers for this case. Notes do not interrupt a running worker."
          disabled={busy}
        />
      </label>
      {selectedRole && warning && <p className="callout warn">{warning}</p>}
      <div className="steering-controls">
        {roles.length > 0 && (
          <select aria-label="Optional agent role to start" value={startRole} onChange={(e) => setStartRole(e.target.value)} disabled={busy}>
            <option value="">Note only (don&apos;t start a run)</option>
            {roles.map((role) => (
              <option key={role.id} value={role.id}>
                Steer &amp; run {role.id}
              </option>
            ))}
          </select>
        )}
        {needsRepoPicker && (
          <select aria-label="Target repository" value={effectiveRepo} onChange={(e) => setRepo(e.target.value)} disabled={busy}>
            {repos.map((candidate) => (
              <option key={candidate} value={candidate}>
                {candidate}
              </option>
            ))}
          </select>
        )}
        <span className="spacer" />
        <button type="submit" className="button small primary" disabled={busy || !text.trim()}>
          {busy ? 'Saving…' : selectedRole ? `Steer & run ${selectedRole.id}` : 'Add note'}
        </button>
      </div>
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

export function CaseView({ id, decision }: { id: string; decision?: string }) {
  const { version, bump } = useRefresh();
  const online = useOnline();
  const { user } = useSession();
  const toast = useToast();
  const detail = useResource(`case:${id}:${version}`, () => api.case(id), 3000);
  const actions = useResource(`case-actions:${id}:${version}`, () => api.caseActions(id), 5000);
  const [moreHistory, setMoreHistory] = useState(true);
  const [history, setHistory] = useState<import('@trimtab/core').AuditEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);
  const [historyError, setHistoryError] = useState<Error>();
  const [tab, setTab] = useState<CaseTab>('overview');
  const progress = useResource(`case-history:${id}:${version}`, () => api.caseHistory(id), 5000);
  const audit = useResource(tab === 'timeline' ? `case-audit:${id}:${version}` : null,
    () => api.audit({ caseId: id, order: 'desc', limit: 50 }), 10000);
  const messages = useResource(`case-messages:${id}:${version}`, () => api.caseMessages(id), 10000);
  const runs = useResource(`case-runs:${id}:${version}`, () => api.caseRuns(id), 3000);
  const external = useResource(`external-runs:${id}`, () => api.externalRuns(id), 3000);
  const runner = useResource('runner', api.runner);
  const rollback = useResource(`case-rollback:${id}:${version}`, () => api.rollbackPlan(id), 5000);
  const pipelineInfo = useResource(user.projects?.tenantWide === false ? null : 'pipeline', api.pipeline);
  const casePipeline = useResource(`case-pipeline:${id}:${version}`, () => api.casePipeline(id), 3000);
  const pullRequests = useResource(`case-pull-requests:${id}:${version}`, () => api.casePullRequests(id), 10000);
  const artifacts = useResource(`case-artifacts:${id}:${version}`, () => api.caseArtifacts(id), 10000);
  const delivery = useResource('delivery:' + id, () => api.delivery(id), 3000);
  const verifications = useResource(`case-verifications:${id}:${version}`, () => api.caseVerifications(id), 10000);
  const [restartOpen, setRestartOpen] = useState(false);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [startingImplementer, setStartingImplementer] = useState(false);
  const [startingReviewer, setStartingReviewer] = useState(false);
  const [queuingMerge, setQueuingMerge] = useState(false);

  const focused = useRef<string | null>(null);
  useEffect(() => {
    if (!decision || !detail.data || !actions.data || actions.error || focused.current === decision) return;
    const target = document.getElementById('decision-' + decision);
    if (target) {
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'center' });
    } else toast.info('That decision is no longer waiting. Check Work history for its outcome.');
    focused.current = decision;
  }, [decision, detail.data, actions.data, actions.error, toast]);

  if (detail.error) return <ErrorNote error={detail.error} />;
  if (!detail.data) return <p className="muted">Loading…</p>;

  const allActions = actions.data ?? [];
  const byId = new Map(allActions.map((a) => [a.id, a]));
  const queued = allActions.filter((a) => a.status === 'queued');
  const ready = queued.filter(action => decisionGroup(user, action) === 'Ready for decision');
  const messageList = messages.data ?? [];
  const prList = pullRequests.data ?? [];
  const queuedMergeKeys = new Set(
    queued
      .filter((a) => isMergeType(a.type) && typeof a.target.repo === 'string' && typeof a.target.pr === 'number')
      .map((a) => `${String(a.target.repo)}#${String(a.target.pr)}`),
  );
  // Deduplicate: PRs already shown inside a unified queued pr.merge decision card aren't repeated below.
  const standalonePrs = prList.filter((pr) => !queuedMergeKeys.has(`${pr.repo}#${pr.number}`));
  const runList = runs.data ?? [];
  const denied = external.error instanceof ApiError && [401, 403].includes(external.error.status);
  const externalRuns = external.data ?? [];
  const close = allActions.findLast(action => action.type === TRIAGE_CLOSE &&
    action.target.requestRevision === (detail.data?.requestRevision ?? 1));
  const managed = runList.find(run => isRunActive(run.status)) ?? runList[0];
  const activity: Activity = {
    ...(close && { ticketClose: { status: close.status, updatedAt: close.updatedAt, uncertain: close.execution?.reconciliation === 'required' } }),
    ...detail.data, pipelinePaused: !!casePipeline.data?.paused,
    queuedCount: queued.filter(action => !action.decisionHold && !action.waitingForReview).length,
    decisionHolds: queued.flatMap(action => action.decisionHold ?? []),
    changesRequested: prList.some(pr => pr.state === 'open' && (pr.changesRequested || pr.reviewStatus === 'changes_requested')),
    stage: casePipeline.data?.stage ?? null, failedCount: allActions.filter(action => action.status === 'failed').length,
    latestRun: managed ? { ...managed, stage: casePipeline.data?.triggers.find(t => t.runId === managed.id)?.stage ?? null } : null,
    externalRuns, delivery: delivery.data ?? { separate: false, events: [] },
  };
  const release = delivery.data?.events.at(-1);
  const pendingMerge = queued.filter(action => isMergeType(action.type));
  const releaseWait = activity.changesRequested ? 'Changes requested · Awaiting revision'
    : pendingMerge.some(action => action.waitingForReview) || prList.some(pr => pr.reviewGate?.blocked)
      ? 'Awaiting automated review'
    : pendingMerge.some(action => action.decisionHold) ? 'Merge on hold'
    : prList.some(pr => pr.state === 'open') ? 'Implemented · Awaiting merge' : 'Awaiting implementation';
  const mayDecide = canWork(user, 'approver', detail.data.repository);
  const mayRecover = mayDecide && user.projects?.tenantWide !== false && release?.stage === 'failed' && !delivery.error;
  const warning = duplicateWarning(activity, !!external.error || !!runs.error || !external.data || !runs.data);
  const recent = audit.data?.entries ?? [];
  const auditEntries = [...new Map([...recent, ...history].map(entry => [entry.seq, entry])).values()];
  const cursor = auditEntries.at(-1)?.seq;
  async function olderEvents() {
    setLoadingHistory(true);
    setHistoryError(undefined);
    try {
      const page = await api.audit({ caseId: id, order: 'desc', beforeSeq: cursor, limit: 50 });
      setHistory([...auditEntries, ...page.entries]);
      setMoreHistory(page.entries.length === 50);
    } catch (error) {
      setHistoryError(error instanceof Error ? error : new Error(String(error)));
    } finally {
      setLoadingHistory(false);
    }
  }
  const showPipeline = Boolean(casePipeline.data && (pipelineInfo.data?.enabled || casePipeline.data.triggers.length > 0));
  const verificationList = verifications.data ?? [];
  const hasQueuedMerge = queued.some(action => isMergeType(action.type));
  const overviewEmpty = !queued.length && !messageList.length && !standalonePrs.length && !verificationList.length;
  const stale = !online || !!external.error || !!runs.error || !!actions.error || !!casePipeline.error;
  const showRelease = delivery.data && (delivery.data.separate || delivery.data.events.length > 0);
  const stages = caseLifecycle({
    source: detail.data.source,
    status: detail.data.status,
    actions: allActions,
    pulls: prList,
    activity,
    stale,
  });
  const takeaway = caseTakeaway({
    status: detail.data.status,
    resolutionReason: detail.data.resolution?.reason,
    ready,
    queued,
    pulls: prList,
    activity,
    stale,
    mayDecide,
  });
  const artifactList = artifacts.data ?? [];
  const hasTicketArtifact = artifactList.some(a => a.kind === 'ticket');

  function showDecisions() {
    setTab('overview');
    requestAnimationFrame(() => {
      const panel = document.getElementById('case-decisions');
      panel?.focus({ preventScroll: true });
      panel?.scrollIntoView({ block: 'start' });
    });
  }
  const isAdmin = canWork(user, 'admin', detail.data.repository);
  const repository = detail.data.repository;
  const caseRunner = user.projects && runner.data ? {
    ...runner.data,
    repos: runner.data.repos.filter(repo => repo === repository),
    roles: runner.data.roles.filter(role => repository && role.repository === repository),
  } : runner.data?.isolated && repository
    ? { ...runner.data, repos: runner.data.repos.filter(repo => repo === repository) } : runner.data;

  const openPull = prList.find(pr => pr.state === 'open' && !pr.mergeConfirmed) ?? null;
  const hasActiveRun = runList.some(run => isRunActive(run.status));
  const hasRunningExternal = externalRuns.some(run => !run.superseded && run.status === 'running');
  const hasImplementer = Boolean(
    caseRunner?.enabled &&
    caseRunner.roles.some(role => role.id === 'implementer') &&
    (!openPull || caseRunner.repos.includes(openPull.repo)),
  );
  const hasReviewer = Boolean(
    caseRunner?.enabled &&
    caseRunner.roles.some(role => role.id === 'reviewer') &&
    openPull &&
    caseRunner.repos.includes(openPull.repo),
  );
  const canStartImplementerNow = Boolean(
    detail.data.status === 'open' &&
    mayDecide &&
    !stale &&
    hasImplementer &&
    !hasActiveRun &&
    !hasRunningExternal &&
    (activity.unconfirmedCallback || (activity.changesRequested && openPull)),
  );
  const reviewerMissingGrant = Boolean(
    openPull?.reviewGate?.stalled &&
    openPull.reviewGate.reason?.includes('does not grant pr.review'),
  );
  const canRunReviewerNow = Boolean(
    detail.data.status === 'open' &&
    mayDecide &&
    !stale &&
    hasReviewer &&
    !hasActiveRun &&
    !reviewerMissingGrant &&
    openPull?.headSha &&
    openPull.reviewGate?.stalled,
  );
  const canQueueMergeNow = Boolean(
    detail.data.status === 'open' &&
    mayDecide &&
    !stale &&
    openPull &&
    openPull.headSha &&
    !openPull.reviewGate?.blocked &&
    !activity.changesRequested &&
    !hasQueuedMerge,
  );

  async function startImplementerNow() {
    if (startingImplementer || !canStartImplementerNow) return;
    setStartingImplementer(true);
    try {
      const feedback = openPull
        ? openPull.events
            .filter(event =>
              ((!event.fromTrimtab && (event.verdict === 'changes_requested' || event.kind === 'comment')) ||
                (event.fromTrimtab && event.verdict === 'changes_requested')) &&
              event.body.trim(),
            )
            .slice(-3)
            .map(event => event.body.replace(/^(Comment only · |Changes requested:\s*)/, '').trim())
            .filter(Boolean)
            .join('\n\n')
        : '';
      const task = openPull
        ? feedback
          ? `Address the requested changes on PR #${openPull.number} (${openPull.repo}):\n\n${feedback}\n\nRead case_pull_requests for full context, commit your fixes, and push to the PR branch.`
          : `Address the requested changes on PR #${openPull.number} (${openPull.repo}). Read case_pull_requests for full context, commit your fixes, and push to the PR branch.`
        : `Continue implementation for ${detail.data!.title}. Read case_actions and case_messages for full context.`;
      const targetRepo = openPull?.repo ?? caseRunner?.repos[0];
      await api.startRun(id, {
        agentId: 'implementer',
        task,
        ...(targetRepo ? { repo: targetRepo } : {}),
        ...(openPull?.headSha ? { pr: openPull.number, headSha: openPull.headSha } : {}),
      });
      toast.success(openPull ? `Started Trimtab implementer on PR #${openPull.number}.` : 'Started Trimtab implementer on this case.');
      bump();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingImplementer(false);
    }
  }

  async function runReviewerNow() {
    if (startingReviewer || !canRunReviewerNow || !openPull?.headSha) return;
    setStartingReviewer(true);
    try {
      await api.startRun(id, {
        agentId: 'reviewer',
        task: `Review PR #${openPull.number} (${openPull.repo}) at commit ${openPull.headSha} against the case requirements and submit a structured verdict with pr_review.`,
        repo: openPull.repo,
        pr: openPull.number,
        headSha: openPull.headSha,
      });
      toast.success(`Started Trimtab reviewer on PR #${openPull.number}.`);
      bump();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setStartingReviewer(false);
    }
  }

  async function queueMergeNow() {
    if (queuingMerge || !canQueueMergeNow || !openPull) return;
    setQueuingMerge(true);
    try {
      await api.proposePullRequestMerge(openPull.id);
      toast.success(`Queued merge proposal for PR #${openPull.number}. Review and approve it below.`);
      bump();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
    } finally {
      setQueuingMerge(false);
    }
  }

  async function confirmDelete() {
    setDeleting(true);
    try {
      await api.deleteCase(id);
      setDeleteOpen(false);
      bump();
      toast.success(`Case ${caseReference(detail.data!.number)} deleted.`);
      window.location.hash = '#/cases';
    } catch (e) {
      toast.error(e instanceof Error ? e.message : String(e));
      setDeleting(false);
    }
  }

  return (
    <>
      <p className="breadcrumb">
        <a href="#/cases">Cases</a> /
      </p>
      <PageHeader
        title={detail.data.title}
        beforeTitle={<CaseSignals item={activity} stale={stale} />}
        actions={
          <div className="row">
            <MotionPreference />
            {isAdmin && (
              <button
                type="button"
                className="button small ghost danger"
                aria-label="Delete case"
                title="Delete case"
                onClick={() => setDeleteOpen(true)}
              >
                <TrashIcon size={14} />
                Delete
              </button>
            )}
          </div>
        }
        subtitle={
          <span className="muted">
            <code>{caseReference(detail.data.number)}</code> · {detail.data.repository && <>{detail.data.repository} · </>}{detail.data.source ?? 'no source'} · opened <Time iso={detail.data.createdAt} />
            {!hasTicketArtifact && (detail.data.url || detail.data.externalRef) && (
              <>
                {' · '}
                {detail.data.url ? (
                  <a href={detail.data.url} target="_blank" rel="noreferrer">
                    {detail.data.externalRef ?? 'Open the original'}
                  </a>
                ) : (
                  <code>{detail.data.externalRef}</code>
                )}
              </>
            )}
            <TicketStatus item={{ ...detail.data, ticketClose: activity.ticketClose }} />
          </span>
        }
      />

      <CaseTraceabilityBar
        caseRecord={detail.data}
        artifacts={artifactList}
        mayEdit={mayDecide && tab === 'actions'}
        onUpdated={bump}
      />

      <div className="case-summary">
        <section className="card card-pad stack-sm case-status-card" aria-label="Current activity">
          <div className="row-between case-status-head">
            <ProcessStageRail stages={stages} />
            <div className="row">
              {(runList.length > 0 || externalRuns.length > 0) && (
                <button className="button small ghost" type="button" onClick={() => setTab('runs')}>Inspect runs</button>
              )}
              {ready.length > 0 && tab !== 'overview' && (
                <button className="button small primary" type="button" onClick={showDecisions}>Review decisions</button>
              )}
            </div>
          </div>
          {external.error && (
            <p className="callout warn" role="alert">
              {denied ? 'You do not have permission to view external activity.'
                : 'External activity unavailable. Previous reports may be out of date.'}
            </p>
          )}
          {(actions.error || runs.error || casePipeline.error) &&
            <p className="callout warn" role="alert">Case status unavailable. Refresh before deciding.</p>}
          {actions.loading || runs.loading || casePipeline.loading || external.loading || delivery.loading
            ? <p className="muted small">Loading case progress…</p>
            : <>
                {!stale && !(takeaway.tone === 'working' && runningSteps(activity, stale).length > 0) && (
                  <div className={`case-takeaway tone-${takeaway.tone}`}>
                    <div className="case-takeaway-copy">
                      <strong className="case-takeaway-title">
                        {takeaway.tone === 'working' && <SpinnerIcon size={15} />}
                        {takeaway.headline}
                      </strong>
                      {takeaway.detail && <p className="case-takeaway-detail">{takeaway.detail}</p>}
                    </div>
                    {canStartImplementerNow && (
                      <button
                        type="button"
                        className="button small primary"
                        disabled={startingImplementer}
                        onClick={() => void startImplementerNow()}
                      >
                        {startingImplementer
                          ? 'Starting…'
                          : openPull && (openPull.changesRequested || openPull.reviewStatus === 'changes_requested')
                            ? `Revise PR #${openPull.number} with implementer`
                            : 'Start implementer now'}
                      </button>
                    )}
                    {reviewerMissingGrant && isAdmin && user.projects?.tenantWide !== false && (
                      <a className="button small" href="#/agents/reviewer/access">
                        Grant pr.review
                      </a>
                    )}
                    {canRunReviewerNow && (
                      <button
                        type="button"
                        className="button small primary"
                        disabled={startingReviewer}
                        onClick={() => void runReviewerNow()}
                      >
                        {startingReviewer ? 'Starting…' : 'Run reviewer now'}
                      </button>
                    )}
                    {canQueueMergeNow && (
                      <button
                        type="button"
                        className="button small primary"
                        disabled={queuingMerge}
                        onClick={() => void queueMergeNow()}
                      >
                        {queuingMerge ? 'Queuing…' : 'Queue merge for approval'}
                      </button>
                    )}
                  </div>
                )}
                <CaseActivity
                  item={activity}
                  stale={stale}
                  hideRoutineHints
                  onRecovery={mayRecover ? () => setRecoveryOpen(true) : undefined}
                  onInspectRuns={() => setTab('runs')}
                />
                <StepControls caseId={id} steps={progress.data?.steps ?? []} events={progress.data?.events ?? []}
                  outlook={progress.data?.outlook} actions={allActions} ticketUrl={detail.data.url}
                  canChange={mayDecide && detail.data.status === 'open' && !stale && !progress.error}
                  onSaved={() => { progress.reload(); actions.reload(); external.reload(); }} />
                <div className="case-controls-footer">
                  <TicketResolution key={id} item={detail.data} actions={allActions} mayDecide={mayDecide && !stale}
                    refresh={() => { detail.reload(); actions.reload(); progress.reload(); }} />
                  <WorkflowRoles runs={externalRuns} actions={allActions} events={progress.data?.events ?? []}
                    paused={!!casePipeline.data?.paused} triggers={casePipeline.data?.triggers ?? []} />
                </div>
              </>}
        </section>

        {delivery.error && <ErrorNote error={delivery.error} />}
        {delivery.data && showRelease && (
          <section className="card card-pad stack-sm" aria-label="Release progress" style={{ overflowWrap: 'anywhere' }}>
            <h2>Release progress</h2>
            {!delivery.data.merged && !release && <p>{releaseWait}</p>}
            {!release && <p>Reporting back and ticket closure require verified delivery.</p>}
            {release?.stage === 'rolled_back' && (
              <div className="callout">
                <strong>Restored on {release.environment}{release.health === 'healthy' && ' · Healthy'}</strong>
                <p><code>{release.restoredArtifact}</code></p>
                <p>The deployment rollback left the merged code unchanged. Delivery remains blocked.</p>
                {release.incidentId && user.projects?.tenantWide !== false &&
                  <a href={'#/incidents/' + release.incidentId}>Recovery incident</a>}
              </div>
            )}
            {release && ['verified', 'delivered'].includes(release.stage) &&
              <p>Last verified on {release.environment} · <code>{release.artifact}</code></p>}
            {release?.stage === 'failed' && release.previousArtifact &&
              <p>Link an incident before requesting approval to restore <code>{release.previousArtifact}</code>.</p>}
            {delivery.data.events.map(event => (
              <details key={event.stage}>
                <summary>{event.environment} · {event.stage === 'rolled_back' ? 'Deployment rolled back' : event.stage}</summary>
                <p>{event.repo} #{event.pr} · <code>{event.commit}</code></p>
                <p>{event.restoredArtifact ? 'Restored image' : 'Artifact'} <code>{event.restoredArtifact ?? event.artifact}</code></p>
                {event.stage === 'tested' && event.previousArtifact && <p>Previous image <code>{event.previousArtifact}</code></p>}
                {event.approvedBy && <p>Approved by {event.approvedBy} · Action <code>{event.actionId}</code></p>}
                {event.health && <p>Docker health check · {event.health}</p>}
              </details>
            ))}
          </section>
        )}

      </div>
      {recoveryOpen && mayRecover && release &&
        <OpenIncidentDrawer open recovery={{ item: detail.data, release }} onClose={() => setRecoveryOpen(false)} />}

      {user.projects?.tenantWide !== false && allActions.some(action => action.status === 'approved') && <ExecutionHolds />}

      <div style={{ marginBottom: 16 }}>
        <Tabs
          active={tab}
          onChange={setTab}
          tabs={[
            { id: 'overview', label: 'Overview', count: ready.length > 0 ? ready.length : undefined },
            { id: 'actions', label: 'Actions & Undo', count: allActions.length },
            { id: 'runs', label: 'Runs & Pipeline' },
            { id: 'timeline', label: 'Audit Timeline' },
          ]}
        />
      </div>

      {tab === 'overview' && (
        <div className={overviewEmpty ? 'case-overview history-only' : 'case-overview'}>
          <WorkHistory events={progress.data?.events} unavailable={!!progress.error || !online} userId={user.id}
            actions={byId} runs={runList} external={externalRuns} triggers={casePipeline.data?.triggers ?? []} pulls={prList} />
          {!overviewEmpty && (
            <div className="stack" id="case-decisions" tabIndex={-1}>
              {messages.error && <ErrorNote error={messages.error} />}
              {pullRequests.error && <ErrorNote error={pullRequests.error} />}
              {verifications.error && <ErrorNote error={verifications.error} />}
              {decisionGroups.map(label => {
                const group = queued.filter(action => decisionGroup(user, action) === label);
                return group.length > 0 && (
                  <section key={label} className="section" style={{ marginTop: 0 }}>
                    <h2>{label} ({group.length})</h2>
                    <div className="stack">
                      {group.map(action => (
                        <div key={action.id + '-' + action.revision} id={'decision-' + action.id} tabIndex={-1}>
                          <ActionCard
                            action={action}
                            pullRequests={prList}
                            unifiedPr={isMergeType(action.type)}
                            onInspectRuns={() => setTab('runs')}
                          />
                        </div>
                      ))}
                    </div>
                  </section>
                );
              })}

              {!hasQueuedMerge && verificationList.length > 0 && (
                <section className="section">
                  <h2>Verification evidence ({verificationList.length})</h2>
                  <VerificationEvidence caseId={id} items={verificationList} />
                </section>
              )}

              {standalonePrs.length > 0 && (
                <section className="section">
                  <h2>Pull requests ({standalonePrs.length})</h2>
                  <PullRequests pullRequests={standalonePrs} />
                </section>
              )}

              {messageList.length > 0 && (
                <details className="card card-pad">
                  <summary>Messages and notes ({messageList.length})</summary>
                  <Conversation messages={messageList} />
                </details>
              )}
            </div>
          )}
        </div>
      )}

      {tab === 'actions' && (
        <div className="stack">
          {mayDecide && detail.data.status === 'open' && <SteeringForm caseId={id} runner={caseRunner} warning={warning} onSaved={bump} />}
          {isAdmin && (
            <details>
              <summary>{detail.data.status === 'open' ? 'Restart or delete' : 'Delete case'}</summary>
              {detail.data.status === 'open' && (
                <>
                  <p className="small">Restart cancels managed runs and resumes the pipeline. External workflows continue.</p>
                  <button type="button" className="button small" disabled={!actions.data || !runs.data || !casePipeline.data || !!actions.error || !!runs.error || !!casePipeline.error} onClick={() => setRestartOpen(true)}>
                    Restart case
                  </button>
                </>
              )}
              <button type="button" className="button small danger" onClick={() => setDeleteOpen(true)}>
                <TrashIcon size={14} />
                Delete
              </button>
            </details>
          )}
          {allActions.filter(action => action.execution?.reconciliation).map(action => (
            <EffectRecovery key={action.id} action={action} mayRecord={isAdmin} openRuns={() => setTab('runs')} />
          ))}
          <section className="section" style={{ marginTop: 0 }}>
            <h2>Actions</h2>
            {allActions.length === 0 ? (
              <Empty title="No actions yet." />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th>Action</th>
                      <th>Agent</th>
                      <th>Tier</th>
                      <th>Status</th>
                      <th>Decided by</th>
                      <th>Links</th>
                    </tr>
                  </thead>
                  <tbody>
                    {allActions.map((a) => (
                      <tr key={a.id}>
                        <td>
                          <code>{a.type}</code>
                        </td>
                        <td>
                          {user.projects?.tenantWide === false ? <code>{a.agentId}</code> : <a href={`#/agents/${encodeURIComponent(a.agentId)}`}>
                            <code>{a.agentId}</code>
                          </a>}
                        </td>
                        <td>
                          <TierBadge tier={a.riskTier} />
                        </td>
                        <td>
                          {a.decisionHold ? <span className="badge status-queued" title={a.decisionHold.reason}>{decisionGroup(user, a)}</span>
                            : a.type === 'github.pr.merge' && a.status === 'rejected' && a.decision?.by.type === 'human' && a.decision.comment
                              ? <span className="badge status-queued">Changes requested</span> : <StatusBadge status={a.status} />}
                          {a.execution?.result?.simulated === true && <span className="badge">Simulated</span>}
                        </td>
                        <td>{a.decision ? <ActorName actor={a.decision.by} /> : <span className="muted">—</span>}</td>
                        <td>
                          <ActionLinksCell action={a} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {rollback.data && rollback.data.length > 0 && (
            <section className="section">
              <h2>Undoing</h2>
              <UndoSection caseId={id} items={rollback.data} mayDecide={mayDecide && user.projects?.tenantWide !== false} />
            </section>
          )}
        </div>
      )}

      {tab === 'runs' && (
        <div className="stack">
          {externalRuns.length > 0 && <ExternalRunHistory runs={externalRuns} actions={allActions} history={progress.data?.events}
            mayReconcile={isAdmin} stale={!!external.error}
            pulls={prList} artifacts={artifacts.data ?? []} checks={verificationList} />}
          {showPipeline && casePipeline.data && (
            <section className="section" style={{ marginTop: 0 }}>
              <h2>Pipeline</h2>
              <CasePipelineSection caseId={id} state={casePipeline.data} mayDecide={mayDecide} />
            </section>
          )}

          <section className="section" style={{ marginTop: showPipeline ? undefined : 0 }}>
            <h2>Managed agent runs</h2>
            <AgentRuns caseId={id} runs={runList} runner={caseRunner} mayDecide={mayDecide && detail.data.status === 'open'} stale={stale}
              pulls={pullRequests.error ? undefined : pullRequests.data}
              warning={warning} historical={!!activity.delivery.merged || caseProgress(activity).external.length > 0} />
          </section>
        </div>
      )}

      {tab === 'timeline' && (
        <section className="section" style={{ marginTop: 0 }}>
          <h2>Audit timeline</h2>
          <p className="muted small">All recorded events and policy versions, newest first. Overview shows the main steps in working order.</p>
          {audit.error && <ErrorNote error={audit.error} />}
          {audit.data && <Timeline entries={auditEntries} actions={byId} />}
          {historyError && <ErrorNote error={historyError} />}
          {moreHistory && recent.length === 50 && <button className="button" disabled={loadingHistory} onClick={olderEvents}>Load older events</button>}
        </section>
      )}

      {isAdmin && restartOpen && (
        <RestartCaseModal
          open={restartOpen}
          caseId={id}
          caseTitle={detail.data.title}
          lastRun={runList[0]}
          activeRuns={runList.filter(run => isRunActive(run.status))}
          warning={warning}
          pendingRules={casePipeline.data?.triggers.filter(trigger => trigger.status === 'pending').map(trigger => trigger.rule) ?? []}
          queued={queued}
          defaultTask={messageList[0]?.text ?? detail.data.title}
          runner={caseRunner}
          onRestarted={(startedRole) => {
            setRestartOpen(false);
            bump();
            toast.success(startedRole ? `Case restarted and ${startedRole} run started.` : 'Case restarted.');
            if (startedRole) setTab('runs');
          }}
          onClose={() => setRestartOpen(false)}
        />
      )}

      {isAdmin && (
        <ConfirmDialog
          open={deleteOpen}
          title={`Delete ${caseReference(detail.data.number)}?`}
          message="This removes the case, messages, actions and run records. Managed runs stop first. External workflows keep running. The audit log remains intact and records case.deleted."
          confirmLabel="Delete case"
          danger
          busy={deleting}
          onConfirm={() => void confirmDelete()}
          onCancel={() => setDeleteOpen(false)}
        />
      )}
    </>
  );
}
