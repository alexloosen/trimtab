import { caseReference } from '@trimtab/core/domain';
import { api } from '../api.ts';
import { TierBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { PlusIcon } from '../components/ui/Icons.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

function formatCycleTime(minutes: number | null): string {
  if (minutes === null) return '—';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rem = minutes % 60;
  return rem > 0 ? `${hours}h ${rem}m` : `${hours}h`;
}

/** Operational command center: active runs, queued decisions, spend, incidents, and delivery health. */
export function CockpitView() {
  const { version } = useRefresh();
  const { user } = useSession();
  const overviewRes = useResource(`cockpit:${version}`, api.cockpit, 4000);
  const queueRes = useResource(`cockpit-queue:${version}`, () => api.actions('queued'), 5000);
  const casesRes = useResource(`cockpit-cases:${version}`, api.cases, 10000);

  const overview = overviewRes.data;
  const queued = queueRes.data ?? [];
  const cases = casesRes.data ?? [];
  const caseTitles = new Map(cases.map((c) => [c.id, c.title]));

  const spendPct =
    overview && overview.dailyBudgetUsd && overview.dailyBudgetUsd > 0
      ? Math.min(100, Math.round((overview.spendTodayUsd / overview.dailyBudgetUsd) * 100))
      : null;

  return (
    <>
      <PageHeader
        title="Cockpit"
        subtitle="Live operational overview — active agent runs, waiting decisions, spend, and delivery health."
        actions={
          <div className="row" style={{ gap: 8 }}>
            {queued.length > 0 && (
              <a href="#/inbox" className="button primary">
                Review inbox ({queued.length})
              </a>
            )}
            {can(user, 'approver') && (
              <a href="#/cases" className={queued.length > 0 ? 'button' : 'button primary'}>
                <PlusIcon size={15} />
                Cases &amp; new task
              </a>
            )}
          </div>
        }
      />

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

      {overview && (
        <>
          <div className="cockpit-stats">
            <a href="#/inbox" className="card cockpit-stat">
              <span className="cockpit-stat-label">Waiting for decision</span>
              <span className="cockpit-stat-value">{overview.queuedActionsCount}</span>
              <span className="cockpit-stat-sub muted small">
                {overview.queuedT3Count > 0 ? `${overview.queuedT3Count} critical (T3)` : 'No critical T3 blockers'}
              </span>
            </a>

            <div className="card cockpit-stat">
              <span className="cockpit-stat-label">Active agent runs</span>
              <span className="cockpit-stat-value">{overview.activeRuns.length}</span>
              <span className="cockpit-stat-sub muted small">
                {overview.activeRuns.length > 0 ? 'Streaming live inside each case' : 'Idle — ready for tasks'}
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
                {overview.metrics.avgCostPerMergedPrUsd !== null && ` · $${overview.metrics.avgCostPerMergedPrUsd.toFixed(2)}/PR`}
              </span>
            </div>
          </div>

          <div className="cockpit-grid">
            <div className="stack">
              <section className="card cockpit-panel">
                <div className="row-between" style={{ marginBottom: 10 }}>
                  <h2>Needs your decision ({queued.length})</h2>
                  {queued.length > 0 && (
                    <a className="small" href="#/inbox">
                      Open Decision Inbox →
                    </a>
                  )}
                </div>
                {queued.length === 0 ? (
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
                          <div className="small">{caseTitles.get(action.caseId) ?? 'Case'}</div>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="card cockpit-panel">
                <h2 style={{ marginBottom: 10 }}>Active runs ({overview.activeRuns.length})</h2>
                {overview.activeRuns.length === 0 ? (
                  <p className="muted small">No agents are running right now.</p>
                ) : (
                  <ul className="cockpit-list">
                    {overview.activeRuns.map((run) => (
                      <li key={run.id} className="cockpit-list-item">
                        <a href={`#/cases/${run.caseId}`} className="cockpit-item-link">
                          <div className="row" style={{ gap: 8 }}>
                            <span className="run-stream-dot live" aria-hidden="true" />
                            <strong>{run.agentId}</strong>
                            <span className="badge status status-queued">{run.status}</span>
                            <span className="spacer" />
                            <span className="muted small">
                              <Time iso={run.startedAt ?? run.createdAt} />
                            </span>
                          </div>
                          <div className="small muted">
                            <code>{caseReference(run.caseNumber)}</code> · {run.caseTitle}
                          </div>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>

            <div className="stack">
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
                            <code className="muted">{caseReference(c.number)}</code>
                            <strong>{c.title}</strong>
                            <span className="spacer" />
                            {c.queuedCount > 0 && <span className="count">{c.queuedCount}</span>}
                          </div>
                          <div className="muted small">
                            {c.stage ?? 'Open'} · {c.source ?? 'direct'} · <Time iso={c.lastActivityAt} />
                          </div>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="card cockpit-panel">
                <h2 style={{ marginBottom: 10 }}>Recent runs</h2>
                {overview.recentRuns.length === 0 ? (
                  <p className="muted small">No completed agent runs yet.</p>
                ) : (
                  <ul className="cockpit-list">
                    {overview.recentRuns.map((run) => (
                      <li key={run.id} className="cockpit-list-item">
                        <a href={`#/cases/${run.caseId}`} className="cockpit-item-link">
                          <div className="row" style={{ gap: 8 }}>
                            <strong>{run.agentId}</strong>
                            <span className={`badge status status-${run.status === 'succeeded' ? 'executed' : run.status === 'cancelled' ? 'rejected' : 'failed'}`}>
                              {run.status.replace('_', ' ')}
                            </span>
                            {run.costUsd !== null && <span className="muted small">${run.costUsd.toFixed(2)}</span>}
                            <span className="spacer" />
                            <span className="muted small">
                              <Time iso={run.finishedAt ?? run.createdAt} />
                            </span>
                          </div>
                          <div className="muted small">
                            <code>{caseReference(run.caseNumber)}</code> · {run.caseTitle}
                          </div>
                        </a>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            </div>
          </div>
        </>
      )}
    </>
  );
}
