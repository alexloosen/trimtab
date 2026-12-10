import type { User } from '@trimtab/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ApiError, api, setActiveTenant, setUnauthorizedHandler, type TenantRef } from './api.ts';
import { ErrorNote } from './components/page.tsx';
import { PageErrorBoundary } from './components/PageErrorBoundary.tsx';
import { Shell } from './components/Shell.tsx';
import { RefreshContext } from './lib/refresh.ts';
import { useResource } from './lib/resource.ts';
import { useRoute, type Route } from './lib/router.ts';
import { can, SessionContext, type SessionState } from './lib/session.ts';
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
import { PolicyView } from './views/PolicyView.tsx';
import { ReportsView } from './views/ReportsView.tsx';
import { SettingsView } from './views/SettingsView.tsx';
import { UsersView } from './views/UsersView.tsx';

function Page({ route, user }: { route: Route; user: User }) {
  switch (route.name) {
    case 'cockpit':
      return <CockpitView />;
    case 'inbox':
      return <InboxView />;
    case 'cases':
      return <CasesView />;
    case 'case':
      return <CaseView id={route.id} />;
    case 'outbox':
      return <OutboxView />;
    case 'agent':
      return <AgentView id={route.id} />;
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
      return <AuditView />;
    case 'policy':
      return <PolicyView initialEditTab={route.edit} initialAgentId={route.agentId} />;
    case 'reports':
      return <ReportsView />;
    case 'settings':
      return <SettingsView section={route.section} />;
  }
}

/** Everything behind the login: the shell with the current page. */
function LoggedIn({ session }: { session: SessionState }) {
  const route = useRoute();
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((n) => n + 1), []);
  const refresh = useMemo(() => ({ version, bump }), [version, bump]);
  const queue = useResource(`nav-queue:${version}`, () => api.actions('queued'), 5000);
  const incidents = useResource(`nav-incidents:${version}`, () => api.incidents(true), 10000);
  const apiDown = queue.error !== undefined && !(queue.error instanceof ApiError) && queue.data === undefined;

  return (
    <SessionContext.Provider value={session}>
      <RefreshContext.Provider value={refresh}>
        <Shell route={route} version={version} queuedCount={queue.data?.length} incidentCount={incidents.data?.length}>
          {apiDown ? (
            <div className="error-note" role="alert">
              Unable to reach the Trimtab server. Check that the server is running and try refreshing the page.
            </div>
          ) : (
            <PageErrorBoundary key={JSON.stringify(route)}>
              <Page route={route} user={session.user} />
            </PageErrorBoundary>
          )}
        </Shell>
      </RefreshContext.Provider>
    </SessionContext.Provider>
  );
}

type Auth = { state: 'checking' } | { state: 'anonymous' } | { state: 'unreachable' } | { state: 'logged-in'; user: User; tenant: TenantRef };

export function App() {
  const [auth, setAuth] = useState<Auth>({ state: 'checking' });

  useEffect(() => {
    setUnauthorizedHandler(() => setAuth({ state: 'anonymous' }));
    loadSession();
  }, []);

  function loadSession() {
    api.session().then(
      ({ user, tenant }) => setAuth({ state: 'logged-in', user, tenant }),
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
    () => (auth.state === 'logged-in' ? { user: auth.user, tenant: auth.tenant, logout, switchTenant, addTenant } : null),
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
        onLogin={(user, tenant) => {
          setActiveTenant(tenant.id);
          window.location.hash = '#/';
          setAuth({ state: 'logged-in', user, tenant });
        }}
      />
    );
  }
  // A new key per tenant, so no page keeps data of the tenant it was showing before.
  return <LoggedIn key={session.tenant.id} session={session} />;
}
