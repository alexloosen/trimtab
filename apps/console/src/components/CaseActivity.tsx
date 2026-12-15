import type { CaseDelivery, CaseSummary, ManagedRunSummary } from '@trimtab/core';
import { caseReference, RUNTIME_NAMES } from '@trimtab/core/domain';
import { ApiError } from '../api.ts';
import { activeCount, attentionPriority, caseProgress, overlap, type Activity } from '../lib/case-progress.ts';
import type { Resource } from '../lib/resource.ts';
import { useOnline } from '../lib/resource.ts';
import { ExternalActivity } from './ExternalActivity.tsx';
import { Time } from './values.tsx';

function ManagedActivity({ run, stale }: { run: ManagedRunSummary; stale: boolean }) {
  const queued = run.status === 'queued';
  const missing = run.runnerState === 'unconfirmed';
  const stopping = run.runnerState === 'stopping';
  const confirmed = run.startedAt ?? run.createdAt;
  return (
    <div className="activity-run">
      <div className="row">
        <span className={queued || missing || stopping ? 'badge status-queued' : 'badge status-executing'}>
          {stale && 'Last known · '}{queued ? 'Queued' : missing ? 'Run unconfirmed' : stopping ? 'Stopping' : 'Running'}
        </span>
        <strong>{run.agentId}{run.stage ? ' · ' + run.stage : queued && ' · Waiting for worker'}</strong>
      </div>
      <details className="activity-origin small">
        <summary>Managed by Trimtab
          {run.trigger ? ' · Rule ' + run.trigger.rule : run.startedBy ? ' · Started by ' + run.startedBy.id : ' · Start source unknown'}
        </summary>
        {run.trigger && <p>A Trimtab pipeline rule requested this run. Pausing the pipeline affects future starts.</p>}
        <p>Check Runs &amp; Pipeline on the case for stop controls. Stopping this run leaves external work and proposed actions in place.</p>
        {(run.runtime || run.model) && <p className="muted">Requested runtime · {[run.runtime && RUNTIME_NAMES[run.runtime],
          run.model].filter(Boolean).join(' · ')}</p>}
      </details>
      <div className="row small activity-times">
        <span>{queued ? 'Queued' : 'Started'} <Time iso={confirmed} /></span>
      </div>
      {missing && <div className="muted small">No active controller found. Check the worker before retrying.</div>}
    </div>
  );
}

const milestones = {
  tested: 'Tested · Awaiting deployment',
  deployed: 'Deployed · Awaiting verification',
  verified: 'Verified · Awaiting delivery confirmation',
  delivered: 'Delivered',
  failed: 'Deployment failed',
  rolled_back: 'Deployment rolled back',
};

function ReleaseStatus({ delivery, onRecovery }: { delivery: CaseDelivery; onRecovery?: () => void }) {
  const { merged, separate, events } = delivery;
  const last = events.at(-1);
  if (!merged && !last) return null;
  const failed = last?.stage === 'failed';
  return (
    <div className={failed ? 'callout warn' : 'activity-release'}>
      <strong>Merged{last ? ' · ' + milestones[last.stage] : separate && ' · Awaiting deployment'}</strong>
      <span className="small"> · {merged?.repo ?? last?.repo} #{merged?.number ?? last?.pr}{last && ' · ' + last.environment}</span>
      {failed && (
        <div className="row small">
          <span>Check release evidence and request a rollback through the approval process.</span>
          {onRecovery ? <button type="button" className="button small" onClick={onRecovery}>Open recovery incident</button>
            : <a href="#/incidents">View incidents</a>}
        </div>
      )}
      {last?.incidentId && <> · <a href={`#/incidents/${last.incidentId}`}>Recovery incident</a></>}
    </div>
  );
}

const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });

function TicketAttention({ item, stale }: { item: Activity; stale: boolean }) {
  const concurrent = overlap(item);
  const { cost, failedChecks, nextDecisionId } = item.attention ?? {};
  if (!concurrent && !cost?.attempts && !failedChecks && !nextDecisionId) return null;
  return (
    <div className="ticket-attention row small">
      {stale && <span>Last known</span>}
      {concurrent && <strong className={concurrent.warning ? 'step-held' : undefined}>{concurrent.text}</strong>}
      {!!failedChecks && <strong className="step-held">{failedChecks} failed {failedChecks === 1 ? 'check' : 'checks'}</strong>}
      {cost && cost.attempts > 0 && <span className="muted">{cost.measured
        ? <>{dollars.format(cost.usd)} · {cost.measured} of {cost.attempts} runs measured{cost.incomplete && ' · Partial'}</>
        : 'Cost unknown'}</span>}
      {!stale && item.id && nextDecisionId &&
        <a href={`#/cases/${item.id}?decision=${encodeURIComponent(nextDecisionId)}`}>Open next decision</a>}
    </div>
  );
}

/** Decisions, runs and release evidence are independent and can all be current at once. */
export function CaseActivity({ item, stale = false, onRecovery }: {
  item: Activity;
  stale?: boolean;
  onRecovery?: () => void;
}) {
  const { external, managed, decision, stage, hints } = caseProgress(item);
  const online = useOnline();
  return (
    <div className="case-activity">
      <TicketAttention item={item} stale={stale || !online} />
      {(external.length > 0 || managed) && <div className="activity-runs">
        <ExternalActivity runs={external} stale={stale} />
        {managed && <ManagedActivity key={managed.id} run={managed} stale={stale || !online} />}
      </div>}
      {item.delivery && <ReleaseStatus delivery={item.delivery} onRecovery={onRecovery} />}
      {stage && !stale && <strong>{stage}</strong>}
      {decision && <div className="small"><strong>{decision}</strong></div>}
      {!stale && hints.map(hint => <p key={hint}>{hint}</p>)}
    </div>
  );
}

export function ActivityNotice({ resource }: { resource: Resource<CaseSummary[]> }) {
  if (resource.error) {
    const denied = resource.error instanceof ApiError && [401, 403].includes(resource.error.status);
    return <p role="alert" className="callout warn">{denied ? 'You do not have permission to view case activity.'
      : 'Case activity unavailable. Previous reports may be out of date.'}</p>;
  }
  if (!resource.data) return <p className="muted" role="status">Loading case activity…</p>;
  return null;
}

function ActivityList({ cases, title, stale }: { cases: CaseSummary[]; title: string; stale: boolean }) {
  return (
    <section className="card cockpit-panel stack">
      <h2>{title}</h2>
      {cases.length === 0 && <p className="muted small">No open runs.</p>}
      {cases.map(item => (
        <div className="activity-case stack-sm" key={item.id}>
          <a href={`#/cases/${item.id}`}><code>{caseReference(item.number)}</code> · {item.title}</a>
          {(item.repository || item.externalRef) && <span className="muted small">
            {[item.repository, item.externalRef].filter(Boolean).join(' · ')}</span>}
          <CaseActivity item={item} stale={stale} />
        </div>
      ))}
    </section>
  );
}

export function LiveCases({ resource, showBlockers = false }: { resource: Resource<CaseSummary[]>; showBlockers?: boolean }) {
  const active: CaseSummary[] = [];
  const blocked: CaseSummary[] = [];
  const releases: CaseSummary[] = [];
  let count = 0;
  for (const item of resource.data ?? []) {
    const open = activeCount(item);
    if (open) {
      active.push(item);
      count += open;
    } else {
      const { awaitingDelivery } = caseProgress(item);
      if (attentionPriority(item) && (showBlockers || item.delivery?.events.at(-1)?.stage === 'failed')) blocked.push(item);
      else if (awaitingDelivery) releases.push(item);
    }
  }
  const stale = !!resource.error;
  const priority = (a: CaseSummary, b: CaseSummary) => attentionPriority(b) - attentionPriority(a);
  active.sort(priority);
  blocked.sort(priority);
  return (
    <div className="stack activity-panels">
      <ActivityNotice resource={resource} />
      {resource.data && (!stale || count > 0) &&
        <ActivityList cases={active} title={`Open runs (${count})`} stale={stale} />}
      {blocked.length > 0 && <ActivityList cases={blocked} title="Needs attention" stale={stale} />}
      {releases.length > 0 && <ActivityList cases={releases} title="Awaiting delivery" stale={stale} />}
    </div>
  );
}
