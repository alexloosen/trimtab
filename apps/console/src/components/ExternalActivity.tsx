import type { Action, CaseArtifact, ExternalRun, ExternalRunStatus, ExternalRunSummary, PullRequest, VerificationArtifact } from '@trimtab/core';
import { isExternalRunActive } from '@trimtab/core/domain';
import { useState } from 'react';
import { api } from '../api.ts';
import { can, useSession } from '../lib/session.ts';
import { useOnline } from '../lib/resource.ts';
import { contactLost, elapsed } from '../lib/case-progress.ts';
import { Time } from './values.tsx';
import { VerificationEvidence } from './VerificationEvidence.tsx';

const badges: Record<ExternalRunStatus, string> = {
  running: 'status-executing', waiting: 'status-queued', succeeded: 'status-executed',
  failed: 'status-failed', cancelled: '', skipped: '',
};

interface Evidence {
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
          <summary><strong>{action.type}</strong> · {action.status}</summary>
          <p>{action.reason}</p>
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
  const { user } = useSession();
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const failedWrite = run.status === 'failed' && run.claim?.step.startsWith('workflow.');
  if (!can(user, 'admin') || run.superseded || !(isExternalRunActive(run.status) || failedWrite)) return null;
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

function Report({ run, evidence }: { run: ExternalRun; evidence: Evidence }) {
  return (
    <div className="external-report">
      <div className="row-between">
        <div className="row">
          <span className={`badge ${badges[run.status]}`}>{run.status[0]?.toUpperCase()}{run.status.slice(1)}</span>
          <strong>{run.reportedAgent ?? 'Workflow'}{run.stage && ` · ${run.stage}`}</strong>
          {!run.reportedAgent && isExternalRunActive(run.status) && <span>Agent status unknown</span>}
          {run.skipReason && <span>{run.skipReason.replaceAll('_', ' ')}</span>}
          {run.superseded && <span>Superseded</span>}
        </div>
        <span>Last confirmed <Time iso={run.lastConfirmedAt} /></span>
      </div>
      <p className="muted small">
        Reported by {run.reporterId}
        {run.startedAt && <> · Workflow started <Time iso={run.startedAt} /></>}
        {' · Execution '}{run.executionUrl
          ? <a href={run.executionUrl} target="_blank" rel="noreferrer">{run.executionId}</a>
          : <code>{run.executionId}</code>} · Attempt {run.attempt} · Report {run.sequence}
      </p>
      <AttemptDetails run={run} evidence={evidence} />
      <Reconcile key={run.sequence} run={run} />
    </div>
  );
}

function CurrentReport({ run, stale }: { run: ExternalRunSummary; stale: boolean }) {
  const active = isExternalRunActive(run.status);
  const lost = !stale && contactLost(run);
  const ticking = active && !lost && !stale;
  const label = lost ? 'Contact lost' : run.status.charAt(0).toUpperCase() + run.status.slice(1);
  return (
    <div className="activity-run">
      <div className="row">
        <span className={`badge ${lost ? 'status-queued' : badges[run.status]}`}>{stale && 'Last known · '}{label}</span>
        <strong>{run.reportedAgent ?? 'Workflow'}{run.stage && ` · ${run.stage}`}</strong>
        {!run.reportedAgent && active && <span>Agent status unknown</span>}
      </div>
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
      <p className="muted small">Trimtab observes these workflows. Use the source system to stop them. See Timeline for earlier reports.</p>
      {runs.map(run => <Report key={run.id} run={run} evidence={evidence} />)}
    </section>
  );
}
