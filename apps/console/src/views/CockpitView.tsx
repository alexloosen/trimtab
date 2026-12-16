import type { Action } from '@trimtab/core';
import { caseReference } from '@trimtab/core/domain';
import { api } from '../api.ts';
import { TierBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { PlusIcon } from '../components/ui/Icons.tsx';
import { Time } from '../components/values.tsx';
import { LiveCases } from '../components/CaseActivity.tsx';
import { MotionPreference, CaseStatusLabel } from '../components/CaseSignals.tsx';
import { activeCount } from '../lib/case-progress.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useResource, type Resource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

function formatCycleTime(minutes: number | null): string {
  if (minutes === null) return '—';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
}

/** Operational command center: active runs, queued decisions, spend, incidents, and delivery health. */
export function CockpitView({ queueRes }: { queueRes: Resource<Action[]> }) {
  const { version } = useRefresh();
  const { user } = useSession();
  const overviewRes = useResource(`cockpit:${version}`, api.cockpit, 4000);
  const casesRes = useResource(`cockpit-cases:${version}`, api.cases, 3000);

  const overview = overviewRes.data;
  const queued = queueRes.data ?? [];
  const critical = queued.filter(action => action.riskTier === 'T3').length;
  const cases = casesRes.data ?? [];
  const outcomes = [
    ...(overview?.recentRuns ?? []).map(run => ({
      ...run, at: run.finishedAt ?? run.createdAt,
      label: run.agentId + ' · Managed' + (run.costUsd === null ? '' : ' · $' + run.costUsd.toFixed(2)),
    })),
    ...(overview?.recentExternalRuns ?? []).map(run => ({
      ...run, at: run.lastConfirmedAt,
      label: [run.reportedAgent ?? 'Workflow', run.stage, 'via ' + run.reporterId].filter(Boolean).join(' · '),
    })),
  ].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 8);
  const casesById = new Map(cases.map(c => [c.id, c]));
  const linkedDecisions = new Set(cases.filter(c => c.attention?.nextDecisionId).map(c => c.id));
  const covered = !casesRes.error && queued.length > 0 && queued.every(action => linkedDecisions.has(action.caseId));

  const spendPct =
    overview && overview.dailyBudgetUsd && overview.dailyBudgetUsd > 0
      ? Math.min(100, Math.round((overview.spendTodayUsd / overview.dailyBudgetUsd) * 100))
      : null;

  return (
    <>
      <PageHeader
        title="Home"
        subtitle={queued.length ? 'Review waiting work and resolve blockers.' : 'Start a case or check work in progress.'}
        actions={
          <div className="row" style={{ gap: 8 }}>
            <MotionPreference />
            {queued.length > 0 && (
              <a href="#/inbox" className="button primary">
                Review inbox ({queued.length})
              </a>
            )}
            {can(user, 'approver') && (
              <a href="#/cases?new" className={queued.length > 0 ? 'button' : 'button primary'}>
                <PlusIcon size={15} />
                New case
              </a>
            )}
          </div>
        }
      />

      {queueRes.error && <ErrorNote error={queueRes.error} />}
      <LiveCases resource={casesRes} showBlockers />
      {!casesRes.error && casesRes.data?.length === 0 && (
        <Empty title="Set up your first case">
          <a href="#/settings">Check setup and simulated integrations</a> before starting a test case.
        </Empty>
      )}
      {overviewRes.error && <ErrorNote error={overviewRes.error} />}

      {overview && (overview.openIncidentsCount > 0 || overview.pausedAgents.length > 0) && (
        <div className="callout warn" style={{ marginBottom: 18 }}>
          <div className="row-between" style={{ gap: 12, flexWrap: 'wrap' }}>
            <div className="stack" style={{ gap: 4 }}>
              {overview.openIncidentsCount > 0 && (
                <span>
                  <strong>
                    {overview.openIncidentsCount} open {overview.openIncidentsCount === 1 ? 'incident' : 'incidents'}
                  </strong>{' '}
                  need attention. <a href="#/incidents">Open incidents →</a>
                </span>
              )}
              {overview.pausedAgents.length > 0 && (
                <span>
                  <strong>Paused agents:</strong>{' '}
                  {overview.pausedAgents.map((agent, index) => (
                    <span key={agent.id}>
                      {index > 0 && ', '}
                      <a href={`#/agents/${encodeURIComponent(agent.id)}`}>
                        <code>{agent.id}</code>
                      </a>
                    </span>
                  ))}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      <div className="stack">
        {!covered && <section className="card cockpit-panel">
          <div className="row-between" style={{ marginBottom: 10 }}>
            <h2>Ready for decision ({queued.length})</h2>
            {queued.length > 0 && (
              <a className="small" href="#/inbox">
                Open Decision Inbox →
              </a>
            )}
          </div>
          {queueRes.error ? <p>Refresh the inbox before deciding.</p>
            : !queueRes.data ? <p>Loading decisions…</p> : queued.length === 0 ? (
            <p className="muted small">All clear — no actions are waiting for approval.</p>
          ) : (
            <ul className="cockpit-list">
              {queued.slice(0, 6).map((action) => (
                <li key={action.id} className="cockpit-list-item">
                  <a href={`#/cases/${action.caseId}`} className="cockpit-item-link">
                    <div className="row" style={{ gap: 8 }}>
                      <TierBadge tier={action.riskTier} />
                      <code>{action.type}</code>
                      <span className="muted small">by {action.agentId}</span>
                      <span className="spacer" />
                      <span className="muted small">
                        <Time iso={action.createdAt} />
                      </span>
                    </div>
                    <div className="small">{casesById.get(action.caseId)?.title ?? 'Case'}</div>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>}

        {overview && (
          <>
            <section className="card cockpit-panel stack-sm">
              <h2>Recent outcomes</h2>
              {outcomes.length === 0 && <p className="muted small">No completed runs yet.</p>}
              <ul className="cockpit-list">
                {outcomes.map(run => {
                  const item = casesById.get(run.caseId);
                  return (
                  <li key={run.id} className="cockpit-list-item">
                    <a href={`#/cases/${run.caseId}`} className="cockpit-item-link">
                      <div className="row">
                        <strong>{run.label}</strong>
                        <span className={`badge status-${run.status === 'succeeded' ? 'executed' : run.status === 'cancelled' ? 'rejected' : 'failed'}`}>
                          {run.status.replace('_', ' ')}
                        </span>
                        <span className="spacer" />
                        <span className="small muted"><Time iso={run.at} /></span>
                      </div>
                      <div className="small muted">
                        {item && <CaseStatusLabel status={item.status} />}
                        {' '}{caseReference(run.caseNumber)} · {run.caseTitle}
                      </div>
                    </a>
                  </li>
                  );
                })}
              </ul>
            </section>

            <details className="stack">
              <summary>Recent cases, spend and trends</summary>
              <div className="cockpit-stats">
                <a href="#/inbox" className="card cockpit-stat">
                  <span className="cockpit-stat-label">Waiting for decision</span>
                  <span className="cockpit-stat-value">{queueRes.data ? queued.length : '–'}</span>
                  <span className="cockpit-stat-sub muted small">
                    {!queueRes.data ? 'Loading inbox' : critical > 0 ? `${critical} critical (T3)` : 'No critical T3 blockers'}
                  </span>
                </a>

                <div className="card cockpit-stat">
                  <span className="cockpit-stat-label">Open runs</span>
                  <span className="cockpit-stat-value">{casesRes.data && !casesRes.error ? cases.reduce((total, c) => total + activeCount(c), 0) : '—'}</span>
                  <span className="cockpit-stat-sub muted small">
                    Managed and external, including waits
                  </span>
                </div>

                <div className="card cockpit-stat">
                  <span className="cockpit-stat-label">Spend (24h)</span>
                  <span className="cockpit-stat-value">${overview.spendTodayUsd.toFixed(2)}</span>
                  {overview.dailyBudgetUsd !== null ? (
                    <>
                      <div className="cockpit-meter" aria-hidden="true">
                        <div className="cockpit-meter-fill" style={{ width: `${spendPct ?? 0}%` }} />
                      </div>
                      <span className="cockpit-stat-sub muted small">
                        of ${overview.dailyBudgetUsd.toFixed(2)} daily budget ({spendPct}%)
                      </span>
                    </>
                  ) : (
                    <span className="cockpit-stat-sub muted small">No daily pipeline budget set</span>
                  )}
                </div>

                <div className="card cockpit-stat">
                  <span className="cockpit-stat-label">First-pass approval (30d)</span>
                  <span className="cockpit-stat-value">
                    {overview.metrics.firstPassApprovalRate !== null ? `${overview.metrics.firstPassApprovalRate}%` : '—'}
                  </span>
                  <span className="cockpit-stat-sub muted small">
                    {overview.metrics.decidedLast30Days > 0
                      ? `${overview.metrics.decidedLast30Days} decisions · ${overview.metrics.mergedPrsLast30Days} merged PRs`
                      : `${overview.metrics.mergedPrsLast30Days} merged PRs in last 30 days`}
                    {overview.metrics.avgCycleTimeMinutes !== null && ` · avg ${formatCycleTime(overview.metrics.avgCycleTimeMinutes)}`}
                    {overview.metrics.avgCostPerMergedPrUsd !== null && ` · ${overview.metrics.avgCostPerMergedPrUsd.toFixed(2)}/PR`}
                  </span>
                </div>
              </div>

              <section className="card cockpit-panel">
                <div className="row-between" style={{ marginBottom: 10 }}>
                  <h2>Recent cases ({cases.length})</h2>
                  <a className="small" href="#/cases">
                    View all →
                  </a>
                </div>
                {cases.length === 0 ? (
                  <Empty title="No cases yet.">Start your first task from the Cases page.</Empty>
                ) : (
                  <ul className="cockpit-list">
                    {cases.slice(0, 6).map((c) => (
                      <li key={c.id} className="cockpit-list-item">
                        <a href={`#/cases/${c.id}`} className="cockpit-item-link">
                          <div className="row" style={{ gap: 8 }}>
                            <CaseStatusLabel status={c.status} />
                            <code className="muted">{caseReference(c.number)}</code>
                            <strong>{c.title}</strong>
                            <span className="spacer" />
                            {c.queuedCount > 0 && <span className="count">{c.queuedCount}</span>}
                          </div>
                          <div className="muted small">
                            {c.source ?? 'direct'} · <Time iso={c.lastActivityAt} />
                          </div>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </details>
          </>
        )}
      </div>
    </>
  );
}
