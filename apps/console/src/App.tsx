import type { Action, User } from '@trimtab/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, setActiveTenant, setUnauthorizedHandler, type TenantRef } from './api.ts';
import { ErrorNote } from './components/page.tsx';
import { PageErrorBoundary } from './components/PageErrorBoundary.tsx';
import { Shell } from './components/Shell.tsx';
import { AuditContext } from './lib/audit-status.ts';
import { RefreshContext } from './lib/refresh.ts';
import { useOnline, useResource, type Resource } from './lib/resource.ts';
import { useRoute, type Route } from './lib/router.ts';
import { can, inInbox, SessionContext, type SessionState } from './lib/session.ts';
import { AccountView } from './views/AccountView.tsx';
import { AgentsView } from './views/AgentsView.tsx';
import { AgentView } from './views/AgentView.tsx';
import { AuditView } from './views/AuditView.tsx';
import { CasesView } from './views/CasesView.tsx';
import { CaseView } from './views/CaseView.tsx';
import { CockpitView } from './views/CockpitView.tsx';
import { InboxView } from './views/InboxView.tsx';
import { IncidentsView } from './views/IncidentsView.tsx';
import { IncidentView } from './views/IncidentView.tsx';
import { LoginView } from './views/LoginView.tsx';
import { OutboxView } from './views/OutboxView.tsx';
import { lazy, Suspense } from 'react';
import { ReportsView } from './views/ReportsView.tsx';
import { UsersView } from './views/UsersView.tsx';

const PolicyView = lazy(async () => ({ default: (await import('./views/PolicyView.tsx')).PolicyView }));
const SettingsView = lazy(async () => ({ default: (await import('./views/SettingsView.tsx')).SettingsView }));

function Page({ route, user, queue }: { route: Route; user: User; queue: Resource<Action[]> }) {
  if (user.projects?.tenantWide === false && !['case', 'cases', 'inbox', 'account'].includes(route.name)) {
    return <InboxView queue={queue} />;
  }
  switch (route.name) {
    case 'cockpit':
      return <CockpitView queueRes={queue} />;
    case 'inbox':
      return <InboxView queue={queue} />;
    case 'cases':
      return <CasesView create={route.create} />;
    case 'case':
      return <CaseView key={route.id} id={route.id} decision={route.decision} />;
    case 'outbox':
      return <OutboxView />;
    case 'agent':
      return <AgentView id={route.id} access={route.access} />;
    case 'agents':
      return <AgentsView />;
    case 'incidents':
      return <IncidentsView />;
    case 'incident':
      return <IncidentView id={route.id} />;
    case 'users':
      return can(user, 'admin') ? <UsersView /> : <ErrorNote error={new Error('Only admins manage users.')} />;
    case 'account':
      return <AccountView />;
    case 'audit':
      return <AuditView initialEvent={route.event} />;
    case 'policy':
      return <PolicyView route={route} />;
    case 'reports':
      return <ReportsView />;
    case 'settings':
      return <SettingsView section={route.section} />;
  }
}

/** Everything behind the login: the shell with the current page. */
function LoggedIn({ session }: { session: SessionState }) {
  const route = useRoute();
  const scoped = session.user.projects?.tenantWide === false;
  useEffect(() => {
    const key = 'setup-resume:' + session.tenant.id + ':' + session.user.id;
    if (route.name === 'settings') sessionStorage.setItem(key, '#/settings/' + route.section);
    else sessionStorage.removeItem(key);
  }, [route, session.tenant.id, session.user.id]);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((n) => n + 1), []);
  const refresh = useMemo(() => ({ version, bump }), [version, bump]);
  const audit = useResource(scoped ? null : 'audit-status:' + session.tenant.id, api.auditStatus, 30000);
  const queue = useResource(`nav-queue:${version}`, async () => (await api.inbox()).filter(action => inInbox(session.user, action)), 5000);
  const incidents = useResource(scoped ? null : `nav-incidents:${version}`, () => api.incidents(true), 10000);
  const online = useOnline();
  const unreachable = !!queue.error && (!(queue.error instanceof ApiError) || queue.error.status >= 500);
  const interrupted = useRef(false);
  useEffect(() => {
    if (interrupted.current && !unreachable && online) window.dispatchEvent(new Event('trimtab-reconnected'));
    interrupted.current = unreachable;
  }, [online, unreachable]);

  return (
    <SessionContext.Provider value={session}>
      <RefreshContext.Provider value={refresh}>
        <AuditContext.Provider value={audit}>
          <Shell route={route} version={version} queuedCount={queue.data?.length} incidentCount={incidents.data?.length}>
            {(!online || unreachable) && (
              <div className="error-note" role="alert">
                Console offline. Reports may be out of date. Trimtab will refresh when it reconnects.
              </div>
            )}
            {queue.data === undefined && unreachable ? null : (
              <PageErrorBoundary key={JSON.stringify(route)}>
                <Suspense fallback={<p role="status">Loading page…</p>}>
                  <Page route={route} user={session.user} queue={queue} />
                </Suspense>
              </PageErrorBoundary>
            )}
          </Shell>
        </AuditContext.Provider>
      </RefreshContext.Provider>
    </SessionContext.Provider>
  );
}

type Auth = { state: 'checking' } | { state: 'anonymous' } | { state: 'unreachable' }
  | { state: 'logged-in'; user: User; tenant: TenantRef; gateway: boolean };

export function App() {
  const [auth, setAuth] = useState<Auth>({ state: 'checking' });

  useEffect(() => {
    setUnauthorizedHandler(() => setAuth({ state: 'anonymous' }));
    loadSession();
  }, []);

  function loadSession() {
    api.session().then(
      ({ user, tenant, gateway = false }) => setAuth({ state: 'logged-in', user, tenant, gateway }),
      (error: unknown) => setAuth({ state: error instanceof ApiError ? 'anonymous' : 'unreachable' }),
    );
  }

  const switchTenant = useCallback((id: string) => {
    setActiveTenant(id);
    window.location.hash = '#/';
    setAuth({ state: 'checking' });
    loadSession();
  }, []);

  const addTenant = useCallback(() => setAuth({ state: 'anonymous' }), []);

  const logout = useCallback(async () => {
    try {
      await api.logout();
    } finally {
      setAuth({ state: 'anonymous' });
    }
  }, []);

  const session = useMemo(
    () => (auth.state === 'logged-in' ? { user: auth.user, tenant: auth.tenant, gateway: auth.gateway, logout, switchTenant, addTenant } : null),
    [auth, logout, switchTenant, addTenant],
  );

  if (auth.state === 'checking') return null;
  if (auth.state === 'unreachable') {
    return (
      <div className="login-page">
        <div className="error-note" role="alert">
          Unable to reach the Trimtab server. Check that the server is running, then reload this page.
        </div>
      </div>
    );
  }
  if (!session) {
    return (
      <LoginView
        onLogin={(user, tenant, method) => {
          setActiveTenant(tenant.id);
          const resume = sessionStorage.getItem('setup-resume:' + tenant.id + ':' + user.id);
          window.location.hash = method === 'setup' ? '#/settings/overview' : resume?.startsWith('#/settings/') ? resume : '#/';
          setAuth({ state: 'logged-in', user, tenant, gateway: method === 'gateway' });
        }}
      />
    );
  }
  // A new key per tenant, so no page keeps data of the tenant it was showing before.
  return <LoggedIn key={session.tenant.id} session={session} />;
}
