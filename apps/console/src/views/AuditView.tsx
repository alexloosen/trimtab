import { api } from '../api.ts';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { ActorName, Hash, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';

const PAGE_SIZE = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** UUIDs are shortened like hashes; readable ids such as agent names are shown in full. */
function SubjectId({ id }: { id: string }) {
  return UUID.test(id) ? <Hash value={id} length={8} /> : <code>{id}</code>;
}

/** The whole audit log, newest first, with the result of verifying the hash chain. */
export function AuditView() {
  const { version } = useRefresh();
  const audit = useResource(`audit:${version}`, () => api.audit({ limit: PAGE_SIZE }), 10000);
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
