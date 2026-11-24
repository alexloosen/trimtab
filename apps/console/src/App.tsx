import type { Actor } from '@trimtab/core';
import { useCallback, useMemo, useState } from 'react';
import { api } from './api.ts';
import { Shell } from './components/Shell.tsx';
import { RefreshContext } from './lib/refresh.ts';
import { useResource } from './lib/resource.ts';
import { useRoute, type Route } from './lib/router.ts';
import { AgentsView } from './views/AgentsView.tsx';
import { AuditView } from './views/AuditView.tsx';
import { CasesView } from './views/CasesView.tsx';
import { CaseView } from './views/CaseView.tsx';
import { InboxView } from './views/InboxView.tsx';
import { PolicyView } from './views/PolicyView.tsx';

function Page({ route, operator }: { route: Route; operator: Actor | null }) {
  switch (route.name) {
    case 'inbox':
      return <InboxView operator={operator} />;
    case 'cases':
      return <CasesView />;
    case 'case':
      return <CaseView id={route.id} operator={operator} />;
    case 'agents':
      return <AgentsView />;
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
      <Shell route={route} version={version} queuedCount={queue.data?.length} operator={me.data?.operator}>
        {apiDown ? (
          <div className="error-note" role="alert">
            The API is not reachable. Start it with <code>npm run dev</code> and make sure Postgres runs (<code>npm run db:up</code>).
          </div>
        ) : (
          <Page route={route} operator={me.data?.operator ?? null} />
        )}
      </Shell>
    </RefreshContext.Provider>
  );
}
