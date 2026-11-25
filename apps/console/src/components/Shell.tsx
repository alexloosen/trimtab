import type { ReactNode } from 'react';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';
import type { Route } from '../lib/router.ts';
import { can, useSession } from '../lib/session.ts';
import { KillSwitchBanner, KillSwitchButtons } from './KillSwitches.tsx';
import { Hash } from './values.tsx';

function ChainBadge({ version }: { version: number }) {
  const chain = useResource(`chain:${version}`, api.verify, 10000);
  if (!chain.data) return <span className="chain-badge muted">Checking chain…</span>;
  if (chain.data.ok) {
    const anchor = chain.data.latestAnchor;
    const anchored = anchor ? `anchored to #${anchor.seq}` : 'not anchored yet';
    return (
      <a className="chain-badge ok" href="#/audit" title={`${chain.data.checked} entries verified; latest hash ${chain.data.lastHash}`}>
        <span className="dot" aria-hidden="true" /> Chain intact · {chain.data.checked} entries · {anchored} · <Hash value={chain.data.lastHash} length={8} />
      </a>
    );
  }
  return (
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

export interface ShellProps {
  route: Route;
  /** Bumped after every change; reloads the chain status. */
  version: number;
  queuedCount: number | undefined;
  /** Incidents not resolved yet. */
  incidentCount: number | undefined;
  children: ReactNode;
}

/** The frame around every page: sidebar navigation, the logged-in user, chain status, content. */
export function Shell({ route, version, queuedCount, incidentCount, children }: ShellProps) {
  const { user, logout } = useSession();
  const switches = useResource(`switches:${version}`, api.switches, 5000);

  return (
    <div className="shell">
      <aside className="sidebar">
        <a className="brand" href="#/">
          <span className="brand-mark" aria-hidden="true" />
          Trimtab
        </a>
        <nav className="nav">
          <NavLink href="#/" label="Inbox" active={route.name === 'inbox'} count={queuedCount} />
          <NavLink href="#/cases" label="Cases" active={route.name === 'cases' || route.name === 'case'} />
          <NavLink href="#/outbox" label="Outbox" active={route.name === 'outbox'} />
          <NavLink href="#/agents" label="Agents" active={route.name === 'agents' || route.name === 'agent'} />
          <NavLink href="#/incidents" label="Incidents" active={route.name === 'incidents' || route.name === 'incident'} count={incidentCount} />
          {can(user, 'admin') && <NavLink href="#/users" label="Users" active={route.name === 'users'} />}
          <NavLink href="#/audit" label="Audit log" active={route.name === 'audit'} />
          <NavLink href="#/policy" label="Policy" active={route.name === 'policy'} />
        </nav>
        <div className="sidebar-foot">
          <a className={route.name === 'account' ? 'user-link active' : 'user-link'} href="#/account">
            <span className="user-name">{user.displayName}</span>
            <span className="muted small">{user.role}</span>
          </a>
          <button type="button" className="button small" onClick={() => void logout()}>
            Log out
          </button>
        </div>
      </aside>
      <div className="main">
        <div className="topbar">
          <KillSwitchButtons switches={switches} />
          <ChainBadge version={version} />
        </div>
        <KillSwitchBanner switches={switches} />
        <main className="content">{children}</main>
      </div>
    </div>
  );
}
