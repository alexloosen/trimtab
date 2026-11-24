import type { ChainStatus } from '@trimtab/core';
import { useState } from 'react';
import { api } from '../api.ts';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { ActorName, Hash, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

const PAGE_SIZE = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUIDs are shortened like hashes; readable ids such as agent names are shown in full. */
function SubjectId({ id }: { id: string }) {
  return UUID.test(id) ? <Hash value={id} length={8} /> : <code>{id}</code>;
}

/** Anchors the newest entry now; admins only (the server also anchors on a schedule). */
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

/** The whole audit log, newest first, with the result of verifying the hash chain and its anchors. */
export function AuditView() {
  const { user } = useSession();
  const { version } = useRefresh();
  const audit = useResource(`audit:${version}`, () => api.audit({ limit: PAGE_SIZE }), 10000);
  const chain = useResource(`verify:${version}`, api.verify, 10000);
  const entries = [...(audit.data?.entries ?? [])].reverse();

  return (
    <>
      <PageHeader title="Audit log">
        <span className="muted">Append-only, hash-chained and anchored outside the database. Newest first.</span>
      </PageHeader>

      {chain.data && <ChainPanel status={chain.data} isAdmin={can(user, 'admin')} />}

      {audit.error && <ErrorNote error={audit.error} />}
      {audit.data && audit.data.entries.length === PAGE_SIZE && (
        <p className="hint">Showing the first {PAGE_SIZE} entries. Paging through longer logs is not built yet.</p>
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
                      <code>{entry.eventType}</code>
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
      )}
    </>
  );
}
