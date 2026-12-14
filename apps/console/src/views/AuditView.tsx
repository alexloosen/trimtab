import type { AuditEntry, ChainStatus } from '@trimtab/core';
import { useState } from 'react';
import { api } from '../api.ts';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { describeEntry } from '../components/Timeline.tsx';
import { useAuditStatus } from '../lib/audit-status.ts';
import { SearchIcon } from '../components/ui/Icons.tsx';
import { ActorName, Hash, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

const PAGE_SIZE = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const COMMON_EVENTS = [
  'action.proposed',
  'action.evaluated',
  'action.approved',
  'action.rejected',
  'action.amended',
  'action.executed',
  'action.failed',
  'action.reconciling',
  'action.reconciled',
  'followup.failed',
  'followup.recovered',
  'callback.unconfirmed',
  'agent.registered',
  'agent.paused',
  'agent.resumed',
  'setting.changed',
  'policy.activated',
  'incident.opened',
  'incident.resolved',
  'switch.halted',
  'switch.released',
];

function SubjectId({ id }: { id: string }) {
  return UUID.test(id) ? <Hash value={id} length={8} /> : <code>{id}</code>;
}

function AnchorButton() {
  const { bump } = useRefresh();
  const [state, setState] = useState<{ busy: boolean; message: string | null }>({ busy: false, message: null });

  async function anchor() {
    setState({ busy: true, message: null });
    try {
      const { anchor: created } = await api.anchor();
      setState({ busy: false, message: created ? `Anchored entry #${created.seq}.` : 'The newest entry is anchored already.' });
      bump();
    } catch (e) {
      setState({ busy: false, message: e instanceof Error ? e.message : String(e) });
    }
  }

  return (
    <span className="row">
      <button type="button" className="button small" onClick={anchor} disabled={state.busy}>
        {state.busy ? 'Anchoring…' : 'Anchor now'}
      </button>
      {state.message && <span className="small">{state.message}</span>}
    </span>
  );
}

function ChainPanel({ status, isAdmin }: { status: ChainStatus; isAdmin: boolean }) {
  if (!status.ok) {
    return (
      <div className="chain-panel broken">
        <strong>Audit log broken at entry #{status.seq}:</strong> {status.reason}.
      </div>
    );
  }
  const anchor = status.latestAnchor;
  return (
    <div className="chain-panel ok">
      <p>
        <strong>Chain intact.</strong> All {status.checked} entries match their hashes and link to their predecessors. Latest hash{' '}
        <Hash value={status.lastHash} length={16} />
      </p>
      <p>
        {anchor ? (
          <>
            <strong>Anchored.</strong> The log matches all {status.anchorsChecked} anchors kept outside the database; the newest covers entry #
            {anchor.seq}, <Time iso={anchor.anchoredAt} />.
            {anchor.seq < status.lastSeq && ` Entries after #${anchor.seq} are covered by the next anchor.`}
          </>
        ) : (
          <>
            <strong>Not anchored yet.</strong> Until an anchor exists outside the database, cut-off newest entries would go unnoticed.
          </>
        )}
      </p>
      {isAdmin && <AnchorButton />}
    </div>
  );
}

/** The audit log, newest first with true cursor pagination and event/actor filters. */
export function AuditView({ initialEvent = '' }: { initialEvent?: string }) {
  const { user } = useSession();
  const { version } = useRefresh();
  const [eventType, setEventType] = useState(initialEvent);
  const [actorId, setActorId] = useState('');
  const [sequence, setSequence] = useState('');
  const filterKey = `${sequence}:${version}:${eventType.trim()}:${actorId.trim()}`;

  const firstPage = useResource(
    `audit:${filterKey}`,
    () =>
      api.audit({
        order: 'desc',
        limit: PAGE_SIZE,
        ...(sequence ? { afterSeq: Number(sequence) - 1, beforeSeq: Number(sequence) + 1 } : {}),
        ...(eventType.trim() ? { eventType: eventType.trim() } : {}),
        ...(actorId.trim() ? { actorId: actorId.trim() } : {}),
      }),
    10000,
  );
  const audit = useAuditStatus();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  async function verify() {
    setBusy(true);
    setFailure(undefined);
    try {
      await api.verify();
    } catch (error) {
      setFailure(error instanceof Error ? error.message : String(error));
    } finally {
      audit.reload();
      setBusy(false);
    }
  }

  const [older, setOlder] = useState<{ key: string; entries: AuditEntry[]; hasMore: boolean; nextBeforeSeq?: number } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<Error | null>(null);

  const activeOlder = older && older.key === filterKey ? older : null;
  const baseEntries = firstPage.data?.entries ?? [];
  const entries = activeOlder ? [...baseEntries, ...activeOlder.entries] : baseEntries;
  const cursor = activeOlder ? activeOlder.nextBeforeSeq : firstPage.data?.nextBeforeSeq;
  const hasMore = activeOlder ? activeOlder.hasMore : baseEntries.length === PAGE_SIZE && cursor !== undefined;

  async function loadOlder() {
    if (cursor === undefined) return;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await api.audit({
        order: 'desc',
        limit: PAGE_SIZE,
        beforeSeq: cursor,
        ...(eventType.trim() ? { eventType: eventType.trim() } : {}),
        ...(actorId.trim() ? { actorId: actorId.trim() } : {}),
      });
      const existing = activeOlder ? activeOlder.entries : [];
      const seen = new Set([...baseEntries, ...existing].map((e) => e.seq));
      const fresh = page.entries.filter((e) => !seen.has(e.seq));
      setOlder({
        key: filterKey,
        entries: [...existing, ...fresh],
        hasMore: page.entries.length === PAGE_SIZE && page.nextBeforeSeq !== undefined,
        nextBeforeSeq: page.nextBeforeSeq,
      });
    } catch (err) {
      setMoreError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      setLoadingMore(false);
    }
  }

  const hasFilters = Boolean(sequence || eventType.trim() || actorId.trim());

  return (
    <>
      <PageHeader
        title="Audit log"
        subtitle="Append-only, hash-chained, and anchored outside the database. Newest entries first."
      />

      <div className="toolbar">
        <button className="button" disabled={busy} onClick={verify}>{busy ? 'Checking…' : 'Verify full history'}</button>
        {audit.error || audit.data?.state === 'unavailable' ? <strong role="alert">Verification unavailable</strong> :
          audit.data?.state === 'stale' && <strong role="alert">Verification stale</strong>}
        {audit.data?.checkedAt && <span>Last check <Time iso={audit.data.checkedAt} /></span>}
        {audit.data?.fullAt && <span>Full check <Time iso={audit.data.fullAt} /></span>}
        {failure && <span role="alert">{failure}</span>}
      </div>
      {!audit.error && (audit.data?.state === 'current' || audit.data?.state === 'broken') && audit.data.chain &&
        <ChainPanel status={audit.data.chain} isAdmin={can(user, 'admin')} />}

      <div className="toolbar" style={{ marginBottom: 16 }}>
        <input aria-label="Entry number" placeholder="Entry number" value={sequence} inputMode="numeric"
          onChange={event => { if (/^(?:[1-9]\d{0,14})?$/.test(event.target.value)) setSequence(event.target.value); }} />
        <div className="search-box" style={{ flex: '1 1 200px', maxWidth: 280 }}>
          <SearchIcon size={15} />
          <input
            type="search"
            list="audit-event-types"
            className="search-input mono"
            value={eventType}
            onChange={(e) => setEventType(e.target.value)}
            placeholder="Filter by event type…"
            aria-label="Filter by event type"
          />
          <datalist id="audit-event-types">
            {COMMON_EVENTS.map((ev) => (
              <option key={ev} value={ev} />
            ))}
          </datalist>
        </div>

        <div className="search-box" style={{ flex: '1 1 180px', maxWidth: 240 }}>
          <SearchIcon size={15} />
          <input
            type="search"
            className="search-input mono"
            value={actorId}
            onChange={(e) => setActorId(e.target.value)}
            placeholder="Filter by actor ID…"
            aria-label="Filter by actor ID"
          />
        </div>

        {hasFilters && (
          <button
            type="button"
            className="button small ghost"
            onClick={() => {
              setEventType('');
              setActorId('');
                setSequence('');
            }}
          >
            Clear filters
          </button>
        )}
      </div>

      {firstPage.error && <ErrorNote error={firstPage.error} />}
      {moreError && <ErrorNote error={moreError} />}

      {firstPage.data && entries.length === 0 && (
        <Empty title={hasFilters ? 'No matching audit entries.' : 'No audit entries yet.'}>
          {hasFilters ? 'Try clearing or broadening the event type or actor ID filter.' : undefined}
        </Empty>
      )}

      {entries.length > 0 && (
        <div className="stack">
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
                {entries.map((entry) => {
                  const subject = (
                    <>
                      {entry.subject.type} <SubjectId id={entry.subject.id} />
                    </>
                  );
                  return (
                    <tr key={entry.seq}>
                      <td className="num muted">{entry.seq}</td>
                      <td className="muted nowrap">
                        <Time iso={entry.occurredAt} />
                      </td>
                      <td>
                        <ActorName actor={entry.actor} />
                      </td>
                      <td>
                        <details><summary>{describeEntry(entry, new Map())} <code>{entry.eventType}</code></summary>
                          <pre>{JSON.stringify(entry, null, 2)}</pre>
                        </details>
                      </td>
                      <td>{entry.caseId ? <a href={`#/cases/${entry.caseId}`}>{subject}</a> : subject}</td>
                      <td className="muted">{entry.policyVersion ? <code>{entry.policyVersion}</code> : '—'}</td>
                      <td>
                        <Hash value={entry.hash} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {hasMore && (
            <div className="row" style={{ justifyContent: 'center' }}>
              <button type="button" className="button" disabled={loadingMore} onClick={loadOlder}>
                {loadingMore ? 'Loading older entries…' : 'Load older entries'}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}
