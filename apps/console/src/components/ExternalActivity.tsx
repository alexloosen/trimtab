import type { Action, CaseArtifact, CaseHistoryEvent, ExternalRun, ExternalRunStatus, ExternalRunSummary, PullRequest, VerificationArtifact } from '@trimtab/core';
import { isExternalRunActive } from '@trimtab/core/domain';
import { useState } from 'react';
import { api } from '../api.ts';
import { useOnline } from '../lib/resource.ts';
import { contactLost, elapsed, runningStep } from '../lib/case-progress.ts';
import { StepIcon } from './CaseSignals.tsx';
import { Time } from './values.tsx';
import { VerificationEvidence } from './VerificationEvidence.tsx';
import { reportedStart, StepSource } from './StepSource.tsx';
import { CommandStatus } from './WorkerControls.tsx';

const badges: Record<ExternalRunStatus, string> = {
  running: 'status-executing', waiting: 'status-queued', succeeded: 'status-executed',
  failed: 'status-failed', cancelled: '', skipped: '',
};

interface Evidence {
  history?: CaseHistoryEvent[];
  mayReconcile: boolean;
  stale: boolean;
  actions: Action[];
  pulls: PullRequest[];
  artifacts: CaseArtifact[];
  checks: VerificationArtifact[];
}

function AttemptDetails({ run, evidence }: { run: ExternalRun; evidence: Evidence }) {
  const { runtime, model, durationMs, costUsd, summary } = run.details ?? {};
  const actions = evidence.actions.filter(a => run.actionIds?.includes(a.id));
  const pulls = evidence.pulls.filter(pr => actions.some(a => a.id === pr.openedByActionId ||
    (a.target.repo === pr.repo && a.target.pr === pr.number)));
  const artifacts = evidence.artifacts.filter(a => a.actionId && run.actionIds?.includes(a.actionId));
  const checks = evidence.checks.filter(check => run.verificationIds?.includes(check.id));
  return (
    <>
      {summary && <p>{summary}</p>}
      {(runtime || model || durationMs !== undefined || costUsd !== undefined) && (
        <p className="small">{[runtime, model, durationMs !== undefined && `${(durationMs / 1000).toLocaleString()} s`,
          costUsd === undefined ? 'Cost unknown' : `$${costUsd}`].filter(Boolean).join(' · ')}</p>
      )}
      {actions.map(action => (
        <details key={action.id} className="small">
          <summary><strong>{action.type}</strong> · {action.decisionHold?.reason ?? action.status}</summary>
          <p>{action.reason}</p>
          {action.decision?.comment && <p>Decision note · {action.decision.comment}</p>}
          {action.execution?.connectorId && <p>Executor · {action.execution.connectorId}</p>}
          <p className="muted">Action <code>{action.id}</code></p>
        </details>
      ))}
      <div className="row">
        {pulls.map(pr => /^https?:\/\//i.test(pr.url) &&
          <a key={pr.id} href={pr.url} target="_blank" rel="noreferrer">{pr.repo}#{pr.number}</a>)}
        {artifacts.map(a => a.url && /^https?:\/\//i.test(a.url) && !pulls.some(pr => pr.url === a.url) &&
          <a key={a.id} href={a.url} target="_blank" rel="noreferrer">{a.label}</a>)}
      </div>
      {checks.length > 0 && <VerificationEvidence caseId={run.caseId} items={checks} />}
    </>
  );
}

function Reconcile({ run }: { run: ExternalRun }) {
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const failedWrite = run.status === 'failed' && run.claim?.step.startsWith('workflow.');
  if (run.superseded || !(isExternalRunActive(run.status) || failedWrite)) return null;
  return (
    <details>
      <summary>Reconcile a stopped workflow</summary>
      <p>Stop the source execution and check the destination first. Leave this attempt open if any effect is uncertain.
        Confirming records a cancellation. A claimed step still needs a new revision.</p>
      <form className="stack-sm" onSubmit={async event => {
        event.preventDefault();
        setSaving(true);
        try {
          await api.confirmStopped(run, note);
          setMessage('Cancellation recorded.');
        } catch (error) {
          setMessage(error instanceof Error ? error.message : 'Check the current attempt before trying again.');
          setSaving(false);
        }
      }}>
        <label>What did you check? Exclude private information.
          <textarea required minLength={12} maxLength={500} value={note} onChange={event => setNote(event.target.value)} />
        </label>
        <button type="submit" className="button small" disabled={saving}>Confirm stopped without a write</button>
        {message && <p role="status">{message}</p>}
      </form>
    </details>
  );
}

function StartControl({ run }: { run: ExternalRunSummary }) {
  const { claim, origin } = run;
  if (claim && claim.outcome !== 'start') {
    return <p>Trimtab declined this start. Check the original attempt before retrying.</p>;
  }
  return (
    <p>{claim
      ? <>Trimtab allowed {origin?.kind === 'connection' ? 'this workflow step' : <strong>{claim.step}</strong>} to start.
        Action approvals are separate. Pausing new starts leaves existing work and pending actions in place.</>
      : 'No start check was recorded for this attempt. Trimtab cannot block future starts through reporting alone.'}
      {isExternalRunActive(run.status) && (run.control?.canStop
        ? ' This worker accepts stop requests at safe checkpoints.'
        : ' Check the source execution to stop work or verify its outcome.')}
    </p>
  );
}

function Report({ run, evidence }: { run: ExternalRun; evidence: Evidence }) {
  const online = useOnline();
  const stale = evidence.stale || !online;
  const lost = !stale && contactLost(run);
  return (
    <div className="external-report">
      <div className="row-between">
        <div className="row">
          <span className={`badge ${lost ? 'status-queued' : badges[run.status]}`}>
            <StepIcon step={runningStep(run, stale)} />
            {stale && 'Last known · '}{lost ? 'Contact lost' : run.status[0]?.toUpperCase() + run.status.slice(1)}
          </span>
          <strong>{run.reportedAgent ?? 'Workflow'}{run.stage && ` · ${run.stage}`}</strong>
          {!run.reportedAgent && isExternalRunActive(run.status) && <span>Agent status unknown</span>}
          {run.skipReason && <span>{run.skipReason.replaceAll('_', ' ')}</span>}
          {run.superseded && <span>Superseded</span>}
        </div>
        <span>Last confirmed <Time iso={run.lastConfirmedAt} /></span>
      </div>
      <p className="muted small">
        Reported by {run.reporterId}
        {run.details?.workflowId && <> · Workflow {run.details.workflowId}</>}
        {run.startedAt && <> · Workflow started <Time iso={run.startedAt} /></>}
        {' · Execution '}{run.executionUrl
          ? <a href={run.executionUrl} target="_blank" rel="noreferrer">{run.executionId}</a>
          : <code>{run.executionId}</code>} · Attempt {run.attempt} · Report {run.sequence}
      </p>
      {run.claim && <p className="small">Step {run.claim.step} · Request {run.claim.requestRevision}
        {run.claim.outcome === 'start' && ' · Start granted by Trimtab'}</p>}
      <details className="small">
        <summary>What can start or stop this work?</summary>
        <StepSource grant={evidence.history?.find(event => event.kind === 'external_run.reported' && event.subjectId === run.id)}
          control={run.control} />
        <StartControl run={run} />
      </details>
      <AttemptDetails run={run} evidence={evidence} />
      {!stale && evidence.mayReconcile && <Reconcile key={run.sequence} run={run} />}
    </div>
  );
}

function RunOrigin({ run }: { run: ExternalRunSummary }) {
  const { origin, claim, details } = run;
  const start = origin?.kind === 'reported' ? reportedStart(origin, claim?.requestRevision)
    : origin?.kind === 'connection' ? `Connection · ${origin.name} · Trigger unknown` : 'External · Trigger unknown';
  const runtime = [details?.runtime, details?.model].filter(Boolean).join(' · ');
  return (
    <details className="activity-origin small">
      <summary>{start}{origin?.kind !== 'reported' && claim && <> · Request {claim.requestRevision}</>}</summary>
      <p>{origin?.kind === 'connection'
        ? 'This connection receives reports from the workflow. It does not launch the worker.'
        : origin?.kind === 'reported'
          ? 'The reporter supplied the trigger and worker. The original requester is unknown.'
          : 'This report does not identify a trigger or requester.'}</p>
      <StartControl run={run} />
      {runtime && <p className="muted">Reported runtime · {runtime}</p>}
      {details?.workflowId && <p className="muted">Workflow ID · {details.workflowId}</p>}
    </details>
  );
}

function CurrentReport({ run, stale }: { run: ExternalRunSummary; stale: boolean }) {
  const active = isExternalRunActive(run.status);
  const lost = !stale && contactLost(run);
  const step = runningStep(run, stale);
  const live = Boolean(step);
  const ticking = active && !lost && !stale;
  const label = lost ? 'Contact lost' : run.status.charAt(0).toUpperCase() + run.status.slice(1);
  const runtimeLabel = [run.details?.runtime, run.details?.model].filter(Boolean).join(' · ');
  return (
    <div className={live ? 'activity-run activity-run-live' : 'activity-run'}>
      {live && <div className="activity-live-bar" aria-hidden="true" />}
      <div className="row">
        <span className={`badge ${lost ? 'status-queued' : badges[run.status]}`}>
          <StepIcon step={step} size={live ? 16 : 15} />{stale && 'Last known · '}{label}
        </span>
        <strong className={live ? 'activity-worker-name' : undefined}>
          {run.reportedAgent ?? 'Workflow'}{run.stage && ` · ${run.stage}`}
        </strong>
        {live && runtimeLabel && <span className="muted small">{runtimeLabel}</span>}
        {!run.reportedAgent && active && <span>Agent status unknown</span>}
      </div>
      <RunOrigin run={run} />
      {run.control?.stop && <CommandStatus command={run.control.stop} />}
      <div className="row small activity-times">
        {run.startedAt && <span>{elapsed(run.startedAt, ticking ? undefined : run.lastConfirmedAt)} {active && !ticking ? 'to last report' : 'elapsed'}</span>}
        <span>Last confirmed <Time iso={run.lastConfirmedAt} /></span>
      </div>
      <div className="small muted">
        Reported by {run.reporterId} · {run.executionUrl
          ? <a href={run.executionUrl} target="_blank" rel="noreferrer">Open {run.executionId}</a>
          : run.executionId} · Attempt {run.attempt}
      </div>
      {lost && <p className="small">Outcome unknown. Check the source execution before starting duplicate work.</p>}
      {run.status === 'failed' && <p className="small" role={stale ? undefined : 'alert'}>
        {run.claim && <>Check {run.claim.step} revision {run.claim.requestRevision}. </>}
        Inspect the failed step in the source execution. Check for partial writes before requesting a new revision.
      </p>}
      {run.status === 'cancelled' && <p className="small">Check the source for partial work.</p>}
    </div>
  );
}

export function ExternalActivity({ runs, stale }: { runs: ExternalRunSummary[]; stale: boolean }) {
  const online = useOnline();
  if (!runs.length) return null;
  return (
    <section className="activity-runs" aria-label="External activity">
      {runs.map(run => <CurrentReport key={run.id} run={run} stale={stale || !online} />)}
    </section>
  );
}

export function ExternalRunHistory({ runs, ...evidence }: Evidence & { runs: ExternalRun[] }) {
  return (
    <section className="card card-pad stack-sm">
      <h2>External workflows</h2>
      <p className="muted small">For steps that check with Trimtab, pause new starts under Current activity. See Work history for earlier stages.</p>
      {runs.map(run => <Report key={run.id} run={run} evidence={evidence} />)}
    </section>
  );
}
