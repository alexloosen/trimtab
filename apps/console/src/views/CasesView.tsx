import { caseReference } from '@trimtab/core/domain';
import { useState } from 'react';
import { api } from '../api.ts';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { SearchIcon } from '../components/ui/Icons.tsx';
import { Tabs } from '../components/ui/Primitives.tsx';
import { Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';

type CaseFilter = 'all' | 'waiting' | 'paused';

/** All cases, most recently active first, with search and status filters. */
export function CasesView() {
  const { version } = useRefresh();
  const casesRes = useResource(`cases:${version}`, api.cases, 10000);
  const [filter, setFilter] = useState<CaseFilter>('all');
  const [query, setQuery] = useState('');

  const cases = casesRes.data ?? [];
  const waitingCount = cases.filter((c) => c.queuedCount > 0).length;
  const pausedCount = cases.filter((c) => c.pipelinePaused).length;

  const trimmed = query.trim().toLowerCase();
  const visible = cases.filter((c) => {
    if (filter === 'waiting' && c.queuedCount === 0) return false;
    if (filter === 'paused' && !c.pipelinePaused) return false;
    if (!trimmed) return true;
    return (
      c.title.toLowerCase().includes(trimmed) ||
      caseReference(c.number).toLowerCase().includes(trimmed) ||
      (c.externalRef?.toLowerCase().includes(trimmed) ?? false) ||
      (c.stage?.toLowerCase().includes(trimmed) ?? false) ||
      (c.source?.toLowerCase().includes(trimmed) ?? false)
    );
  });

  return (
    <>
      <PageHeader
        title="Cases"
        subtitle="One case per request or workflow, collecting every message, agent run, pull request, and governed action."
      />

      {casesRes.error && <ErrorNote error={casesRes.error} />}

      {cases.length > 0 && (
        <div className="toolbar" style={{ marginBottom: 16 }}>
          <div className="search-box" style={{ flex: '1 1 240px', maxWidth: 380 }}>
            <SearchIcon size={15} />
            <input
              type="search"
              className="search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by title, TT-number, reference, stage…"
              aria-label="Search cases"
            />
          </div>
          <Tabs
            active={filter}
            onChange={setFilter}
            tabs={[
              { id: 'all', label: 'All', count: cases.length },
              { id: 'waiting', label: 'Waiting for approval', count: waitingCount },
              ...(pausedCount > 0 ? [{ id: 'paused' as const, label: 'Paused', count: pausedCount }] : []),
            ]}
          />
        </div>
      )}

      {casesRes.data?.length === 0 && (
        <Empty title="No cases yet.">
          Cases are created automatically when inbound mail arrives, an agent opens one over MCP or REST, or a policy change is proposed.
        </Empty>
      )}

      {cases.length > 0 && visible.length === 0 && (
        <Empty title="No matching cases.">Try clearing your search query or switching filter tabs.</Empty>
      )}

      {visible.length > 0 && (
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
              {visible.map((c) => (
                <tr key={c.id}>
                  <td className="wide">
                    <a href={`#/cases/${c.id}`}>
                      <code className="muted" style={{ marginRight: 8 }}>
                        {caseReference(c.number)}
                      </code>
                      {c.title}
                    </a>
                    {c.externalRef && (
                      <p className="muted small mono" style={{ marginTop: 2 }}>
                        {c.externalRef}
                      </p>
                    )}
                  </td>
                  <td className="nowrap">
                    {c.stage ?? <span className="muted">—</span>}
                    {c.pipelinePaused && <span className="badge status status-queued"> paused</span>}
                  </td>
                  <td className="muted">{c.source ?? '—'}</td>
                  <td className="num">{c.actionCount}</td>
                  <td className="num">{c.queuedCount > 0 ? <span className="count">{c.queuedCount}</span> : <span className="muted">0</span>}</td>
                  <td className="muted nowrap">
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
