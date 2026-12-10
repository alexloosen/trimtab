import type { Action } from '@trimtab/core';
import { useEffect, useMemo, useState } from 'react';
import { api } from '../api.ts';
import { ActionCard } from '../components/ActionCard.tsx';
import { Conversation } from '../components/Conversation.tsx';
import { StatusBadge, TierBadge } from '../components/badges.tsx';
import { Empty, ErrorNote, PageHeader } from '../components/page.tsx';
import { SearchIcon } from '../components/ui/Icons.tsx';
import { Disclosure, Tabs } from '../components/ui/Primitives.tsx';
import { ActorName, Time } from '../components/values.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';

type TierFilter = 'all' | 'T3' | 'T2';

function CaseContextPanel({ caseId, currentActionId }: { caseId: string; currentActionId: string }) {
  const { version } = useRefresh();
  const messagesRes = useResource(`inbox-ctx-msg:${caseId}:${version}`, () => api.caseMessages(caseId));
  const actionsRes = useResource(`inbox-ctx-act:${caseId}:${version}`, () => api.caseActions(caseId));

  const messages = messagesRes.data ?? [];
  const otherActions = (actionsRes.data ?? []).filter((candidate) => candidate.id !== currentActionId);

  if (messages.length === 0 && otherActions.length === 0) return null;

  return (
    <section className="card inbox-context">
      <div className="row-between" style={{ marginBottom: 8 }}>
        <h3 style={{ margin: 0, fontSize: 14 }}>Case context</h3>
        <a className="small" href={`#/cases/${caseId}`}>
          Open full case <kbd className="kbd-hint">O</kbd>
        </a>
      </div>
      <div className="stack">
        {messages.length > 0 && (
          <Disclosure title={`Brief & conversation (${messages.length})`} defaultOpen={messages.length <= 3}>
            <Conversation messages={messages} />
          </Disclosure>
        )}
        {otherActions.length > 0 && (
          <Disclosure title={`Previous actions on this case (${otherActions.length})`}>
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Action</th>
                    <th>Agent</th>
                    <th>Tier</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {otherActions.map((item) => (
                    <tr key={item.id}>
                      <td>
                        <code>{item.type}</code>
                      </td>
                      <td>
                        <ActorName actor={{ type: 'agent', id: item.agentId }} />
                      </td>
                      <td>
                        <TierBadge tier={item.riskTier} />
                      </td>
                      <td>
                        <StatusBadge status={item.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Disclosure>
        )}
      </div>
    </section>
  );
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Decision Workspace: split-pane triage inbox with filters, case context, and keyboard shortcuts
 * (j/k navigate, a approve, r reject, e edit, o open case).
 */
export function InboxView() {
  const { version } = useRefresh();
  const queue = useResource(`queue:${version}`, () => api.actions('queued'), 5000);
  const cases = useResource(`cases:${version}`, api.cases);
  const titles = useMemo(() => new Map((cases.data ?? []).map((c) => [c.id, c.title])), [cases.data]);

  const [tierFilter, setTierFilter] = useState<TierFilter>('all');
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const items = useMemo(() => queue.data ?? [], [queue.data]);
  const agents = useMemo(() => [...new Set(items.map((a) => a.agentId))].sort(), [items]);
  const t3Count = items.filter((a) => a.riskTier === 'T3').length;
  const t2Count = items.filter((a) => a.riskTier === 'T2').length;

  const visible = useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    return items.filter((action) => {
      if (tierFilter !== 'all' && action.riskTier !== tierFilter) return false;
      if (agentFilter !== 'all' && action.agentId !== agentFilter) return false;
      if (!trimmed) return true;
      const caseTitle = titles.get(action.caseId) ?? '';
      return (
        action.type.toLowerCase().includes(trimmed) ||
        action.agentId.toLowerCase().includes(trimmed) ||
        action.reason.toLowerCase().includes(trimmed) ||
        caseTitle.toLowerCase().includes(trimmed)
      );
    });
  }, [items, tierFilter, agentFilter, query, titles]);

  const selectedIndex = useMemo(() => {
    if (visible.length === 0) return -1;
    const found = selectedId ? visible.findIndex((a) => a.id === selectedId) : 0;
    return found >= 0 ? found : 0;
  }, [visible, selectedId]);

  const selected: Action | null = selectedIndex >= 0 ? (visible[selectedIndex] ?? null) : null;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (isEditableTarget(event.target)) return;
      if (visible.length === 0 || !selected) return;

      const key = event.key.toLowerCase();
      if (key === 'j' || event.key === 'ArrowDown') {
        event.preventDefault();
        const next = visible[Math.min(selectedIndex + 1, visible.length - 1)];
        if (next) setSelectedId(next.id);
      } else if (key === 'k' || event.key === 'ArrowUp') {
        event.preventDefault();
        const prev = visible[Math.max(selectedIndex - 1, 0)];
        if (prev) setSelectedId(prev.id);
      } else if (key === 'o') {
        event.preventDefault();
        window.location.hash = `#/cases/${selected.caseId}`;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible, selected, selectedIndex]);

  return (
    <>
      <PageHeader
        title="Decision Inbox"
        subtitle="Actions held back by policy for human judgment — review context, diffs, and decide without leaving Trimtab."
      />

      {queue.error && <ErrorNote error={queue.error} />}

      {items.length > 0 && (
        <div className="toolbar" style={{ marginBottom: 16 }}>
          <div className="search-box" style={{ flex: '1 1 220px', maxWidth: 340 }}>
            <SearchIcon size={15} />
            <input
              type="search"
              className="search-input"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter by action, case, agent, reason…"
              aria-label="Filter queued actions"
            />
          </div>
          <Tabs
            active={tierFilter}
            onChange={setTierFilter}
            tabs={[
              { id: 'all', label: 'All', count: items.length },
              ...(t3Count > 0 ? [{ id: 'T3' as const, label: 'T3 Critical', count: t3Count }] : []),
              ...(t2Count > 0 ? [{ id: 'T2' as const, label: 'T2 Review', count: t2Count }] : []),
            ]}
          />
          {agents.length > 1 && (
            <select
              aria-label="Filter by agent"
              className="inbox-agent-filter"
              value={agentFilter}
              onChange={(e) => setAgentFilter(e.target.value)}
            >
              <option value="all">All agents</option>
              {agents.map((agent) => (
                <option key={agent} value={agent}>
                  {agent}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {queue.data?.length === 0 && (
        <Empty title="Nothing waits for you.">
          Reads and internal, reversible actions run on their own. Anything visible outside or hard to undo lands here.
        </Empty>
      )}

      {items.length > 0 && visible.length === 0 && (
        <Empty title="No matching queued actions.">Try clearing your search or switching filter tabs.</Empty>
      )}

      {selected && (
        <>
          <div className="inbox-workspace">
            <nav className="inbox-list" aria-label="Queued actions">
              {visible.map((action) => {
                const isSelected = action.id === selected.id;
                const caseTitle = titles.get(action.caseId) ?? 'Unknown case';
                return (
                  <button
                    key={action.id}
                    type="button"
                    className={isSelected ? `inbox-row active tier-edge-${(action.riskTier ?? 't3').toLowerCase()}` : `inbox-row tier-edge-${(action.riskTier ?? 't3').toLowerCase()}`}
                    aria-current={isSelected ? 'true' : undefined}
                    onClick={() => setSelectedId(action.id)}
                  >
                    <div className="inbox-row-top">
                      <TierBadge tier={action.riskTier} />
                      <code className="inbox-row-type">{action.type}</code>
                      <span className="spacer" />
                      <span className="muted small">
                        <Time iso={action.createdAt} />
                      </span>
                    </div>
                    <div className="inbox-row-title">{caseTitle}</div>
                    <div className="inbox-row-meta muted small">
                      <span>by {action.agentId}</span>
                      <span>·</span>
                      <span className="inbox-row-reason">{action.reason}</span>
                    </div>
                  </button>
                );
              })}
            </nav>

            <div className="inbox-detail stack">
              <ActionCard
                key={selected.id}
                action={selected}
                caseTitle={titles.get(selected.caseId) ?? 'Unknown case'}
                enableShortcuts
              />
              <CaseContextPanel caseId={selected.caseId} currentActionId={selected.id} />
            </div>
          </div>

          <p className="inbox-shortcuts-bar muted small" aria-label="Keyboard shortcuts">
            <span>
              <kbd className="kbd-hint">J</kbd>/<kbd className="kbd-hint">K</kbd> navigate
            </span>
            <span>
              <kbd className="kbd-hint">A</kbd> approve
            </span>
            <span>
              <kbd className="kbd-hint">R</kbd> reject
            </span>
            <span>
              <kbd className="kbd-hint">E</kbd> edit
            </span>
            <span>
              <kbd className="kbd-hint">O</kbd> open case
            </span>
          </p>
        </>
      )}
    </>
  );
}
