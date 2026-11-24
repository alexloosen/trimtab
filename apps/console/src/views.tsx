// Only types from @trimtab/core: its runtime code uses node:crypto and must not end up in the browser bundle.
import type { Action, Actor, AuditEntry, CaseSummary, RiskTier } from '@trimtab/core';
import { ActionCard } from './ActionCard.tsx';
import { api } from './api.ts';
import { useRefresh, useResource } from './hooks.ts';
import { ActorName, Empty, ErrorNote, Hash, PageHeader, StatusBadge, TierBadge, Time } from './ui.tsx';

function useCaseTitles() {
  const { version } = useRefresh();
  const cases = useResource(`cases:${version}`, api.cases);
  return new Map((cases.data ?? []).map((c) => [c.id, c.title]));
}

export function InboxView({ operator }: { operator: Actor | null }) {
  const { version } = useRefresh();
  const queue = useResource(`queue:${version}`, () => api.actions('queued'), 5000);
  const titles = useCaseTitles();

  return (
    <>
      <PageHeader title="Inbox">
        <span className="muted">Actions the policy holds back for a human, oldest first.</span>
      </PageHeader>
      {queue.error && <ErrorNote error={queue.error} />}
      {queue.data?.length === 0 && (
        <Empty title="Nothing waits for you.">
          Reads and internal, reversible actions run on their own. Anything visible outside or hard to undo lands here.
        </Empty>
      )}
      <div className="stack">
        {queue.data?.map((action) => (
          <ActionCard key={action.id} action={action} caseTitle={titles.get(action.caseId) ?? 'Unknown case'} operator={operator} />
        ))}
      </div>
    </>
  );
}

export function CasesView() {
  const { version } = useRefresh();
  const cases = useResource(`cases:${version}`, api.cases, 10000);

  return (
    <>
      <PageHeader title="Cases">
        <span className="muted">One case per customer request, with everything agents and humans did for it.</span>
      </PageHeader>
      {cases.error && <ErrorNote error={cases.error} />}
      {cases.data?.length === 0 && (
        <Empty title="No cases yet.">
          Run <code>npm run demo:seed</code> to add three cases from the reference pipeline.
        </Empty>
      )}
      {cases.data && cases.data.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Case</th>
                <th>Source</th>
                <th className="num">Actions</th>
                <th className="num">Waiting</th>
                <th>Last activity</th>
              </tr>
            </thead>
            <tbody>
              {cases.data.map((c: CaseSummary) => (
                <tr key={c.id}>
                  <td>
                    <a href={`#/cases/${c.id}`}>{c.title}</a>
                  </td>
                  <td className="muted">{c.source ?? '—'}</td>
                  <td className="num">{c.actionCount}</td>
                  <td className="num">{c.queuedCount > 0 ? <span className="count">{c.queuedCount}</span> : <span className="muted">0</span>}</td>
                  <td className="muted">
                    <Time iso={c.lastActivityAt} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

function describe(entry: AuditEntry, actions: Map<string, Action>): string {
  const action = entry.subject.type === 'action' ? actions.get(entry.subject.id) : undefined;
  const type = action?.type ?? (typeof entry.payload.type === 'string' ? entry.payload.type : 'an action');
  switch (entry.eventType) {
    case 'case.opened':
      return `opened the case “${String(entry.payload.title)}”`;
    case 'action.proposed':
      return `proposed ${type}`;
    case 'action.evaluated':
      return `rated ${type} ${String(entry.payload.tier)} → ${String(entry.payload.decision)}`;
    case 'action.approved':
      return `approved ${type}`;
    case 'action.rejected':
      return `rejected ${type}`;
    default:
      return entry.eventType;
  }
}

function Timeline({ entries, actions }: { entries: AuditEntry[]; actions: Map<string, Action> }) {
  return (
    <ol className="timeline">
      {entries.map((entry) => (
        <li key={entry.seq} className={`timeline-item event-${entry.eventType.replace('.', '-')}`}>
          <span className="timeline-dot" aria-hidden="true" />
          <div className="timeline-body">
            <p>
              <ActorName actor={entry.actor} /> {describe(entry, actions)}
              {entry.eventType === 'action.evaluated' && typeof entry.payload.reason === 'string' && (
                <span className="muted"> — {entry.payload.reason}</span>
              )}
              {typeof entry.payload.comment === 'string' && <span className="muted"> — “{entry.payload.comment}”</span>}
            </p>
            <p className="muted small">
              <Time iso={entry.occurredAt} /> · #{entry.seq}
              {entry.policyVersion && (
                <>
                  {' '}
                  · <code>{entry.policyVersion}</code>
                </>
              )}{' '}
              · <Hash value={entry.hash} />
            </p>
          </div>
        </li>
      ))}
    </ol>
  );
}

export function CaseView({ id, operator }: { id: string; operator: Actor | null }) {
  const { version } = useRefresh();
  const detail = useResource(`case:${id}:${version}`, () => api.case(id));
  const actions = useResource(`case-actions:${id}:${version}`, () => api.caseActions(id), 5000);
  const audit = useResource(`case-audit:${id}:${version}`, () => api.audit({ caseId: id, limit: 1000 }), 5000);

  if (detail.error) return <ErrorNote error={detail.error} />;
  if (!detail.data) return <p className="muted">Loading…</p>;

  const byId = new Map((actions.data ?? []).map((a) => [a.id, a]));
  const queued = (actions.data ?? []).filter((a) => a.status === 'queued');

  return (
    <>
      <p className="breadcrumb">
        <a href="#/cases">Cases</a> /
      </p>
      <PageHeader title={detail.data.title}>
        <span className="muted">
          {detail.data.source ?? 'no source'} · opened <Time iso={detail.data.createdAt} />
        </span>
      </PageHeader>

      {queued.length > 0 && (
        <section className="section">
          <h2>Waiting for a decision</h2>
          <div className="stack">
            {queued.map((action) => (
              <ActionCard key={action.id} action={action} operator={operator} />
            ))}
          </div>
        </section>
      )}

      <section className="section">
        <h2>Actions</h2>
        {actions.data?.length === 0 && <p className="muted">No actions yet.</p>}
        {actions.data && actions.data.length > 0 && (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Agent</th>
                  <th>Tier</th>
                  <th>Status</th>
                  <th>Decided by</th>
                </tr>
              </thead>
              <tbody>
                {actions.data.map((a) => (
                  <tr key={a.id}>
                    <td>
                      <code>{a.type}</code>
                    </td>
                    <td>{a.agentId}</td>
                    <td>
                      <TierBadge tier={a.riskTier} />
                    </td>
                    <td>
                      <StatusBadge status={a.status} />
                    </td>
                    <td>{a.decision ? <ActorName actor={a.decision.by} /> : <span className="muted">—</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="section">
        <h2>Timeline</h2>
        <p className="muted small">Straight from the audit log: who did what, under which policy version.</p>
        {audit.error && <ErrorNote error={audit.error} />}
        {audit.data && <Timeline entries={audit.data.entries} actions={byId} />}
      </section>
    </>
  );
}

export function AuditView() {
  const { version } = useRefresh();
  const audit = useResource(`audit:${version}`, () => api.audit({ limit: 1000 }), 10000);
  const chain = useResource(`verify:${version}`, api.verify, 10000);
  const entries = [...(audit.data?.entries ?? [])].reverse();

  return (
    <>
      <PageHeader title="Audit log">
        <span className="muted">Append-only and hash-chained. Newest first.</span>
      </PageHeader>

      {chain.data && (
        <div className={`chain-panel ${chain.data.ok ? 'ok' : 'broken'}`}>
          {chain.data.ok ? (
            <>
              <strong>Chain intact.</strong> All {chain.data.checked} entries match their hashes and link to their predecessors. Latest hash{' '}
              <Hash value={chain.data.lastHash} length={16} />
            </>
          ) : (
            <>
              <strong>Chain broken at entry #{chain.data.seq}:</strong> {chain.data.reason}. {chain.data.checked} entries before it are intact.
            </>
          )}
        </div>
      )}

      {audit.error && <ErrorNote error={audit.error} />}
      {audit.data && audit.data.entries.length === 1000 && (
        <p className="hint">Showing the first 1000 entries. Paging through longer logs is not built yet.</p>
      )}
      {entries.length > 0 && (
        <div className="table-wrap">
          <table className="table audit-table">
            <thead>
              <tr>
                <th className="num">#</th>
                <th>When</th>
                <th>Actor</th>
                <th>Event</th>
                <th>Subject</th>
                <th>Policy</th>
                <th>Hash</th>
              </tr>
            </thead>
            <tbody>
              {entries.map((entry) => (
                <tr key={entry.seq}>
                  <td className="num muted">{entry.seq}</td>
                  <td className="muted nowrap">
                    <Time iso={entry.occurredAt} />
                  </td>
                  <td>
                    <ActorName actor={entry.actor} />
                  </td>
                  <td>
                    <code>{entry.eventType}</code>
                  </td>
                  <td>
                    {entry.caseId ? (
                      <a href={`#/cases/${entry.caseId}`}>
                        {entry.subject.type} <Hash value={entry.subject.id} length={8} />
                      </a>
                    ) : (
                      <>
                        {entry.subject.type} <Hash value={entry.subject.id} length={8} />
                      </>
                    )}
                  </td>
                  <td className="muted">{entry.policyVersion ? <code>{entry.policyVersion}</code> : '—'}</td>
                  <td>
                    <Hash value={entry.hash} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const DECISION_LABELS = { allow: 'runs automatically', queue: 'waits for a human', deny: 'is rejected' } as const;
const RISK_TIERS = ['T0', 'T1', 'T2', 'T3'] as const satisfies readonly RiskTier[];

export function PolicyView() {
  const policy = useResource('policy', api.policy);
  if (policy.error) return <ErrorNote error={policy.error} />;
  if (!policy.data) return <p className="muted">Loading…</p>;
  const { data } = policy;

  return (
    <>
      <PageHeader title="Policy">
        <code>{data.version}</code>
      </PageHeader>
      {data.description && <p className="lead">{data.description}</p>}

      <section className="section">
        <h2>Tiers</h2>
        <ul className="tier-list">
          {RISK_TIERS.map((tier: RiskTier) => (
            <li key={tier}>
              <TierBadge tier={tier} /> {DECISION_LABELS[data.tiers[tier]]}
            </li>
          ))}
        </ul>
      </section>

      <section className="section">
        <h2>Rules</h2>
        <p className="muted small">Checked top to bottom; the first match wins. Anything no rule covers falls back to the last row.</p>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Action type</th>
                <th>Tier</th>
                <th>Decision</th>
                <th>Reason</th>
              </tr>
            </thead>
            <tbody>
              {data.rules.map((rule) => (
                <tr key={rule.match}>
                  <td>
                    <code>{rule.match}</code>
                  </td>
                  <td>
                    <TierBadge tier={rule.tier} />
                  </td>
                  <td className={rule.decision ? 'override' : 'muted'}>{rule.decision ?? data.tiers[rule.tier]}</td>
                  <td>{rule.reason}</td>
                </tr>
              ))}
              <tr className="fallback-row">
                <td>
                  <em>anything else</em>
                </td>
                <td>
                  <TierBadge tier={data.fallback.tier} />
                </td>
                <td className="muted">{data.tiers[data.fallback.tier]}</td>
                <td>{data.fallback.reason}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
