import { useCallback, useMemo, useState } from 'react';
import { api } from './api.ts';
import { RefreshContext, useResource, useRoute, type Route } from './hooks.ts';
import { ActorName, Hash } from './ui.tsx';
import { AuditView, CasesView, CaseView, InboxView, PolicyView } from './views.tsx';

function ChainBadge({ version }: { version: number }) {
  const chain = useResource(`chain:${version}`, api.verify, 10000);
  if (!chain.data) return <span className="chain-badge muted">Checking chain…</span>;
  return chain.data.ok ? (
    <a className="chain-badge ok" href="#/audit" title={`${chain.data.checked} entries verified; latest hash ${chain.data.lastHash}`}>
      <span className="dot" aria-hidden="true" /> Chain intact · {chain.data.checked} entries · <Hash value={chain.data.lastHash} length={8} />
    </a>
  ) : (
    <a className="chain-badge broken" href="#/audit">
      <span className="dot" aria-hidden="true" /> Chain broken at #{chain.data.seq}
    </a>
  );
}

function NavLink({ href, active, label, count }: { href: string; active: boolean; label: string; count?: number }) {
  return (
    <a href={href} className={active ? 'nav-link active' : 'nav-link'} aria-current={active ? 'page' : undefined}>
      <span>{label}</span>
      {count !== undefined && count > 0 && <span className="count">{count}</span>}
    </a>
  );
}

function Page({ route }: { route: Route }) {
  const me = useResource('me', api.me);
  const operator = me.data?.operator ?? null;
  switch (route.name) {
    case 'inbox':
      return <InboxView operator={operator} />;
    case 'cases':
      return <CasesView />;
    case 'case':
      return <CaseView id={route.id} operator={operator} />;
    case 'audit':
      return <AuditView />;
    case 'policy':
      return <PolicyView />;
  }
}

export function App() {
  const route = useRoute();
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((n) => n + 1), []);
  const refresh = useMemo(() => ({ version, bump }), [version, bump]);
  const queue = useResource(`nav-queue:${version}`, () => api.actions('queued'), 5000);
  const me = useResource('me', api.me);
  const apiDown = queue.error !== undefined && queue.data === undefined;

  return (
    <RefreshContext.Provider value={refresh}>
      <div className="shell">
        <aside className="sidebar">
          <a className="brand" href="#/">
            <span className="brand-mark" aria-hidden="true" />
            Trimtab
          </a>
          <nav className="nav">
            <NavLink href="#/" label="Inbox" active={route.name === 'inbox'} count={queue.data?.length} />
            <NavLink href="#/cases" label="Cases" active={route.name === 'cases' || route.name === 'case'} />
            <NavLink href="#/audit" label="Audit log" active={route.name === 'audit'} />
            <NavLink href="#/policy" label="Policy" active={route.name === 'policy'} />
          </nav>
          <div className="sidebar-foot muted small">
            {me.data &&
              (me.data.operator ? (
                <>
                  Operator <ActorName actor={me.data.operator} />
                </>
              ) : (
                'No operator configured'
              ))}
          </div>
        </aside>
        <div className="main">
          <div className="topbar">
            <ChainBadge version={version} />
          </div>
          <main className="content">
            {apiDown ? (
              <div className="error-note" role="alert">
                The API is not reachable. Start it with <code>npm run dev</code> and make sure Postgres runs (<code>npm run db:up</code>).
              </div>
            ) : (
              <Page route={route} />
            )}
          </main>
        </div>
      </div>
    </RefreshContext.Provider>
  );
}
