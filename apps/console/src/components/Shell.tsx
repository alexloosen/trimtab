import { useState, type ReactNode } from 'react';
import { api } from '../api.ts';
import { useAuditStatus } from '../lib/audit-status.ts';
import { useResource } from '../lib/resource.ts';
import type { Route } from '../lib/router.ts';
import { can, useSession } from '../lib/session.ts';
import { useTheme, type ThemeChoice } from '../lib/theme.ts';
import { KillSwitchBanner, KillSwitchButtons } from './KillSwitches.tsx';
import {
  AgentsIcon,
  AuditIcon,
  CasesIcon,
  InboxIcon,
  IncidentsIcon,
  MenuIcon,
  MonitorIcon,
  MoonIcon,
  OutboxIcon,
  PolicyIcon,
  ReportsIcon,
  SettingsIcon,
  SunIcon,
  UsersIcon,
  XIcon,
} from './ui/Icons.tsx';
import { Hash } from './values.tsx';

function ChainBadge() {
  const { data, error } = useAuditStatus();
  if (error || data?.state === 'unavailable' || data?.state === 'stale') {
    return <a className="chain-badge broken" href="#/audit">Verification {error ? 'unavailable' : data?.state}</a>;
  }
  const chain = data?.chain;
  if (!chain) return <span className="chain-badge">Checking chain…</span>;
  if (chain.ok) {
    const anchor = chain.latestAnchor;
    const anchored = anchor ? `anchored #${anchor.seq}` : 'unanchored';
    return (
      <a className="chain-badge ok" href="#/audit" title={`${chain.checked} entries verified at ${data?.checkedAt}, latest hash ${chain.lastHash}`}>
        <span className="dot" aria-hidden="true" />
        <span>
          Chain intact · {chain.checked} · {anchored} · <Hash value={chain.lastHash} length={8} />
        </span>
      </a>
    );
  }
  return (
    <a className="chain-badge broken" href="#/audit">
      <span className="dot" aria-hidden="true" /> Chain broken at #{chain.seq}
    </a>
  );
}

function NavLink({
  href,
  active,
  label,
  icon,
  count,
  onNavigate,
}: {
  href: string;
  active: boolean;
  label: string;
  icon: ReactNode;
  count?: number;
  onNavigate: () => void;
}) {
  return (
    <a href={href} className={active ? 'nav-link active' : 'nav-link'} aria-current={active ? 'page' : undefined} onClick={onNavigate}>
      {icon}
      <span className="nav-label">{label}</span>
      {count !== undefined && count > 0 && <span className="count">{count}</span>}
    </a>
  );
}

function TenantSwitcher() {
  const { tenant, switchTenant, addTenant } = useSession();
  const sessions = useResource('tenant-sessions', api.tenantSessions);
  const others = (sessions.data ?? []).filter((session) => session.tenant.id !== tenant.id);
  return (
    <div className="tenant-switcher">
      <label className="sr-only" htmlFor="tenant-switch">
        Tenant
      </label>
      {others.length > 0 ? (
        <select id="tenant-switch" value={tenant.id} onChange={(event) => switchTenant(event.target.value)}>
          <option value={tenant.id}>{tenant.name}</option>
          {others.map((session) => (
            <option key={session.tenant.id} value={session.tenant.id}>
              {session.tenant.name}
            </option>
          ))}
        </select>
      ) : (
        <span className="tenant-name" id="tenant-switch">
          {tenant.name}
        </span>
      )}
      <button type="button" className="link-button small" onClick={addTenant}>
        Switch or add tenant
      </button>
    </div>
  );
}

function ThemeToggle() {
  const [theme, setTheme] = useTheme();
  const choices: { id: ThemeChoice; label: string; icon: ReactNode }[] = [
    { id: 'light', label: 'Light theme', icon: <SunIcon size={13} /> },
    { id: 'system', label: 'System theme', icon: <MonitorIcon size={13} /> },
    { id: 'dark', label: 'Dark theme', icon: <MoonIcon size={13} /> },
  ];
  return (
    <div className="theme-toggle" role="group" aria-label="Color theme">
      {choices.map((choice) => (
        <button
          key={choice.id}
          type="button"
          className={theme === choice.id ? 'active' : undefined}
          title={choice.label}
          aria-label={choice.label}
          aria-pressed={theme === choice.id}
          onClick={() => setTheme(choice.id)}
        >
          {choice.icon}
        </button>
      ))}
    </div>
  );
}

export interface ShellProps {
  route: Route;
  version: number;
  queuedCount: number | undefined;
  incidentCount: number | undefined;
  children: ReactNode;
}

/** The frame around every page: grouped sidebar navigation, theme & tenant switcher, topbar switches & audit status. */
export function Shell({ route, version, queuedCount, incidentCount, children }: ShellProps) {
  const { user, logout, tenant } = useSession();
  const [menuOpen, setMenuOpen] = useState(false);
  const scoped = user.projects?.tenantWide === false;
  const switches = useResource(scoped ? null : `switches:${version}`, api.switches, 5000);
  const closeMenu = () => setMenuOpen(false);

  return (
    <div className="shell">
      <aside className={menuOpen ? 'sidebar open' : 'sidebar'}>
        <div className="brand-row">
          <a className="brand" href="#/" onClick={closeMenu}>
            <span className="brand-mark" aria-hidden="true" />
            Trimtab
          </a>
          <button
            type="button"
            className="icon-btn mobile-menu-btn"
            aria-label={menuOpen ? 'Close navigation' : 'Open navigation'}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {menuOpen ? <XIcon size={18} /> : <MenuIcon size={18} />}
          </button>
        </div>

        <div className="sidebar-body">
          <nav className="nav" aria-label="Primary">
            <div className="nav-group">
              <span className="nav-group-label">Work</span>
              {!scoped && <NavLink href="#/" label="Home" icon={<MonitorIcon />} active={route.name === 'cockpit'} onNavigate={closeMenu} />}
              <NavLink href="#/inbox" label="Inbox" icon={<InboxIcon />} active={route.name === 'inbox' || (scoped && route.name === 'cockpit')} count={queuedCount} onNavigate={closeMenu} />
              <NavLink href="#/cases" label="Cases" icon={<CasesIcon />} active={route.name === 'cases' || route.name === 'case'} onNavigate={closeMenu} />
            </div>
            {!scoped && <>
              <div className="nav-group">
                <span className="nav-group-label">Configuration</span>
                <NavLink href="#/agents" label="Agents" icon={<AgentsIcon />} active={route.name === 'agents' || route.name === 'agent'} onNavigate={closeMenu} />
                <NavLink href="#/policy" label="Policy" icon={<PolicyIcon />} active={route.name === 'policy'} onNavigate={closeMenu} />
                <NavLink href="#/settings" label="Settings" icon={<SettingsIcon />} active={route.name === 'settings'} onNavigate={closeMenu} />
              </div>
              <div className="nav-group">
                <span className="nav-group-label">Operations</span>
                <NavLink
                  href="#/incidents"
                  label="Incidents"
                  icon={<IncidentsIcon />}
                  active={route.name === 'incidents' || route.name === 'incident'}
                  count={incidentCount}
                  onNavigate={closeMenu}
                />
                <NavLink href="#/outbox" label="Outbox" icon={<OutboxIcon />} active={route.name === 'outbox'} onNavigate={closeMenu} />
                <NavLink href="#/audit" label="Audit log" icon={<AuditIcon />} active={route.name === 'audit'} onNavigate={closeMenu} />
                <NavLink href="#/reports" label="Reports" icon={<ReportsIcon />} active={route.name === 'reports'} onNavigate={closeMenu} />
              </div>
              {can(user, 'admin') && <div className="nav-group">
                <span className="nav-group-label">Administration</span>
                <NavLink href="#/users" label="Users" icon={<UsersIcon />} active={route.name === 'users'} onNavigate={closeMenu} />
              </div>}
            </>}
          </nav>

          <div className="sidebar-foot">
            <TenantSwitcher />
            <div className="sidebar-user-row">
              <a className={route.name === 'account' ? 'user-link active' : 'user-link'} href="#/account" onClick={closeMenu}>
                <span className="user-name">{user.displayName}</span>
                <span className="muted small">{user.role}</span>
              </a>
            </div>
            <div className="sidebar-actions">
              <ThemeToggle />
              <button type="button" className="button small" onClick={() => void logout()}>
                Log out
              </button>
            </div>
          </div>
        </div>
      </aside>

      <div className="main">
        <div className="topbar">
          <strong className="small">{tenant.name}</strong>
          {incidentCount ? <a href="#/incidents" className="small">{incidentCount} open {incidentCount === 1 ? 'incident' : 'incidents'}</a> : null}
          <span className="spacer" />
          {switches.error && <span role="alert">Stop controls unavailable</span>}
          {!scoped && <KillSwitchButtons switches={switches} />}
          {!scoped && <ChainBadge />}
        </div>
        {!scoped && <KillSwitchBanner switches={switches} />}
        <main className={'content content-' + route.name}>{children}</main>
      </div>
    </div>
  );
}
