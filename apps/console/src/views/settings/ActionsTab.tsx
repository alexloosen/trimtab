import type { ConnectorOverviewView, JsonObject } from '@trimtab/core';
import { useState } from 'react';
import { TierBadge } from '../../components/badges.tsx';
import { SchemaFields } from '../../components/SchemaFields.tsx';
import { api } from '../../api.ts';
import { useResource } from '../../lib/resource.ts';
import { ErrorNote } from '../../components/page.tsx';
import { SearchIcon } from '../../components/ui/Icons.tsx';
import { StatusPill, Tabs } from '../../components/ui/Primitives.tsx';
import { Json } from '../../components/values.tsx';

const HANDLING: Record<'allow' | 'queue' | 'deny', string> = {
  allow: 'runs at once',
  queue: 'waits for approval',
  deny: 'refused',
};

export function ActionsTab({ connectors }: { connectors: ConnectorOverviewView[] }) {
  const catalog = useResource('execution-modes', api.catalog);
  const modes = new Map(catalog.data?.map(item => [item.type, item.mode]));
  const [filter, setFilter] = useState<'all' | 'real' | 'simulated' | 'internal' | 'unavailable'>('all');
  const [query, setQuery] = useState('');

  const rows = connectors.flatMap((connector) =>
    connector.types.map((spec) => ({
      connector,
      spec,
    })),
  );

  const normalized = query.trim().toLowerCase();
  const filtered = rows.filter(({ connector, spec }) => {
    if (filter !== 'all' && filter !== modes.get(spec.type)) return false;
    if (!normalized) return true;
    return (
      spec.type.toLowerCase().includes(normalized) ||
      spec.description.toLowerCase().includes(normalized) ||
      connector.name.toLowerCase().includes(normalized)
    );
  });

  const count = (mode: string) => rows.filter(row => modes.get(row.spec.type) === mode).length;

  return (
    <div className="stack">
      {catalog.error && <ErrorNote error={catalog.error} />}
      <div className="toolbar">
        <div className="search-box">
          <SearchIcon size={15} />
          <input
            className="search-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter action types or connectors…"
            aria-label="Filter action types"
          />
        </div>
        <Tabs
          tabs={[
            { id: 'all', label: 'All', count: rows.length },
            { id: 'real', label: 'Real', count: count('real') },
            { id: 'simulated', label: 'Simulated', count: count('simulated') },
            { id: 'internal', label: 'Internal', count: count('internal') },
            { id: 'unavailable', label: 'Unavailable', count: count('unavailable') },
          ]}
          active={filter}
          onChange={setFilter}
        />
      </div>

      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th>Action type</th>
              <th>Connector</th>
              <th>Description & fields</th>
              <th>Policy</th>
              <th>Undo</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map(({ connector, spec }) => (
              <tr key={`${connector.id}:${spec.type}`}>
                <td className="nowrap">
                  <code>{spec.type}</code>
                  {spec.route && <p className="muted small">→ {spec.route}</p>}
                </td>
                <td className="nowrap">
                  <StatusPill tone={modes.get(spec.type) === 'real' ? 'connected' : 'simulated'} label={modes.get(spec.type) ?? 'Unknown'} />
                  {modes.get(spec.type) === 'real' && <p className="small">{connector.name}</p>}
                </td>
                <td className="wide">
                  <p>{spec.description}</p>
                  <details className="schema-details">
                    <summary className="muted small">Fields an agent sends</summary>
                    <h4>Target</h4>
                    <SchemaFields schema={spec.target as JsonObject} />
                    <h4>Payload</h4>
                    <SchemaFields schema={spec.payload as JsonObject} />
                    <details style={{ marginTop: 6 }}>
                      <summary className="muted small">Raw JSON Schema</summary>
                      <div className="action-data">
                        <Json value={spec.target as JsonObject} />
                        <Json value={spec.payload as JsonObject} />
                      </div>
                    </details>
                  </details>
                </td>
                <td className="nowrap">
                  <a href={`#/policy/check?action=${encodeURIComponent(spec.type)}`}>Check a permission</a>
                  <TierBadge tier={spec.policy.tier} />
                  <p className="muted small" title={`${spec.policy.reason} (rule: ${spec.policy.rule})`}>
                    {HANDLING[spec.policy.decision]}
                  </p>
                  {spec.grantedTo && (
                    <p className="muted small">{spec.grantedTo.length > 0 ? `for ${spec.grantedTo.join(', ')}` : 'no agent granted'}</p>
                  )}
                </td>
                <td className="small">
                  {spec.readOnly ? <span className="muted">reads only</span> : spec.undo ? spec.undo.how : <span className="muted">cannot be undone</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
