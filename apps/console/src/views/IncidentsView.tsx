import { incidentReference } from '@trimtab/core/domain';
import { useState } from 'react';
import { api } from '../api.ts';
import { IncidentStatusBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { OpenIncidentDrawer } from '../components/OpenIncidentDrawer.tsx';
import { PlusIcon, SearchIcon } from '../components/ui/Icons.tsx';
import { Tabs } from '../components/ui/Primitives.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';

type IncidentFilter = 'unresolved' | 'all';

/** Incidents, newest first (ADR 0015); approvers open them via Drawer, circuit breakers open them automatically. */
export function IncidentsView() {
  const { user } = useSession();
  const mayOpen = can(user, 'approver');
  const { version } = useRefresh();
  const incidentsRes = useResource(`incidents:${version}`, () => api.incidents(), 10000);
  const [filter, setFilter] = useState<IncidentFilter>('unresolved');
  const [query, setQuery] = useState('');
  const [drawerOpen, setDrawerOpen] = useState(false);

  const incidents = incidentsRes.data ?? [];
  const unresolvedCount = incidents.filter((inc) => inc.status !== 'resolved' && inc.status !== 'reviewed').length;
  const effectiveFilter: IncidentFilter = filter === 'unresolved' && unresolvedCount === 0 && incidents.length > 0 ? 'all' : filter;

  const trimmed = query.trim().toLowerCase();
  const visible = incidents.filter((inc) => {
    const openState = inc.status !== 'resolved' && inc.status !== 'reviewed';
    if (effectiveFilter === 'unresolved' && !openState) return false;
    if (!trimmed) return true;
    return (
      inc.title.toLowerCase().includes(trimmed) ||
      incidentReference(inc.number).toLowerCase().includes(trimmed) ||
      (inc.agentId?.toLowerCase().includes(trimmed) ?? false)
    );
  });

  return (
    <>
      <PageHeader
        title="Incidents"
        subtitle="Track operational issues, circuit-breaker trips, containment actions, and postmortems."
        actions={
          mayOpen && (
            <button type="button" className="button primary" onClick={() => setDrawerOpen(true)}>
              <PlusIcon size={14} /> Open incident
            </button>
          )
        }
      />

      {incidentsRes.error && <ErrorNote error={incidentsRes.error} />}

      {incidents.length > 0 && (
        <div className="toolbar" style={{ marginBottom: 16 }}>
          <div className="search-box" style={{ flex: '1 1 220px', maxWidth: 340 }}>
            <SearchIcon size={15} />
            <input
              type="search"
              className="search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search by INC-number, title, agent…"
              aria-label="Search incidents"
            />
          </div>
          <Tabs
            active={effectiveFilter}
            onChange={setFilter}
            tabs={[
              { id: 'unresolved', label: 'Unresolved', count: unresolvedCount },
              { id: 'all', label: 'All', count: incidents.length },
            ]}
          />
        </div>
      )}

      {incidentsRes.data?.length === 0 && (
        <Empty title="No incidents.">
          Circuit breakers open incidents automatically when an agent behaves abnormally, or approvers can open one manually.
        </Empty>
      )}

      {incidents.length > 0 && visible.length === 0 && (
        <Empty title="No matching incidents.">Try switching to All or clearing the search filter.</Empty>
      )}

      {visible.length > 0 && (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Incident</th>
                <th>Status</th>
                <th>Agent</th>
                <th>Opened</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((incident) => (
                <tr key={incident.id}>
                  <td className="wide">
                    <a href={`#/incidents/${incident.id}`}>
                      <code style={{ marginRight: 8 }}>{incidentReference(incident.number)}</code>
                      {incident.title}
                    </a>
                  </td>
                  <td>
                    <IncidentStatusBadge status={incident.status} />
                  </td>
                  <td>
                    {incident.agentId ? (
                      <a href={`#/agents/${encodeURIComponent(incident.agentId)}`}>
                        <code>{incident.agentId}</code>
                      </a>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="muted nowrap">
                    <Time iso={incident.createdAt} /> by{' '}
                    {incident.trigger.kind === 'person' ? <ActorName actor={incident.openedBy} /> : `${incident.trigger.kind} ${incident.trigger.rule}`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {drawerOpen && <OpenIncidentDrawer open onClose={() => setDrawerOpen(false)} />}
    </>
  );
}
