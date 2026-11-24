import { api } from '../api.ts';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';

/** All cases, most recently active first. */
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
                <th>Stage</th>
                <th>Source</th>
                <th className="num">Actions</th>
                <th className="num">Waiting</th>
                <th>Last activity</th>
              </tr>
            </thead>
            <tbody>
              {cases.data.map((c) => (
                <tr key={c.id}>
                  <td>
                    <a href={`#/cases/${c.id}`}>{c.title}</a>
                  </td>
                  <td className="nowrap">
                    {c.stage ?? <span className="muted">—</span>}
                    {c.pipelinePaused && <span className="badge status status-queued"> paused</span>}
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
