import type { TenantConfigOverview } from '@trimtab/core';
import { useState, type ReactNode } from 'react';
import { api } from '../api.ts';
import { ErrorNote, PageHeader } from '../components/page.tsx';
import { CatalogIcon, CpuIcon, PipelineIcon, PlugIcon, ServerIcon, SettingsIcon, WorkflowIcon } from '../components/ui/Icons.tsx';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { ExecutionHolds } from '../components/ExecutionHolds.tsx';
import type { SettingsSection } from '../lib/router.ts';
import { can, useSession } from '../lib/session.ts';
import { ActionsTab } from './settings/ActionsTab.tsx';
import { ContextPacksTab } from './settings/ContextPacksTab.tsx';
import { IntegrationsTab } from './settings/IntegrationsTab.tsx';
import { OverviewTab } from './settings/OverviewTab.tsx';
import { PipelineTab } from './settings/PipelineTab.tsx';
import { RuntimesTab } from './settings/RuntimesTab.tsx';
import { SystemTab } from './settings/SystemTab.tsx';
import { WorkflowsTab } from './settings/WorkflowsTab.tsx';

interface NavTab {
  id: SettingsSection;
  label: string;
  href: string;
  icon: ReactNode;
  adminOnly?: boolean;
}

const TABS: NavTab[] = [
  { id: 'overview', label: 'Overview', href: '#/settings/overview', icon: <SettingsIcon size={14} /> },
  { id: 'integrations', label: 'Integrations', href: '#/settings/integrations', icon: <PlugIcon size={14} />, adminOnly: true },
  { id: 'workflows', label: 'Workflows', href: '#/settings/workflows', icon: <WorkflowIcon size={14} />, adminOnly: true },
  { id: 'runtimes', label: 'AI Runtimes', href: '#/settings/runtimes', icon: <CpuIcon size={14} />, adminOnly: true },
  { id: 'pipeline', label: 'Pipeline', href: '#/settings/pipeline', icon: <PipelineIcon size={14} />, adminOnly: true },
  { id: 'context', label: 'Context Packs', href: '#/settings/context', icon: <CatalogIcon size={14} />, adminOnly: true },
  { id: 'actions', label: 'Action Catalog', href: '#/settings/actions', icon: <CatalogIcon size={14} /> },
  { id: 'system', label: 'System', href: '#/settings/system', icon: <ServerIcon size={14} />, adminOnly: true },
];

export function SettingsView({ section }: { section: SettingsSection }) {
  const { user } = useSession();
  const isAdmin = can(user, 'admin');
  const { version, bump } = useRefresh();
  const setupRes = useResource(`settings-setup:${version}`, () => api.setup());
  const configRes = useResource(`settings-config:${version}:${isAdmin}`, () => (isAdmin ? api.config() : Promise.resolve(null)));
  const [optimistic, setOptimistic] = useState<{ base: TenantConfigOverview | null; next: TenantConfigOverview } | null>(null);

  const fetched = configRes.data ?? null;
  const config = optimistic && optimistic.base === fetched ? optimistic.next : fetched;
  const connectors = config?.connectors ?? setupRes.data?.connectors ?? [];
  const visibleTabs = TABS.filter((tab) => !tab.adminOnly || isAdmin);
  const activeSection: SettingsSection = visibleTabs.some((t) => t.id === section) ? section : 'overview';

  function handleUpdated(next: TenantConfigOverview) {
    setOptimistic({ base: fetched, next });
    bump();
  }

  const loading = setupRes.loading || (isAdmin && configRes.loading && !config);
  const loadError = configRes.error ?? setupRes.error;

  return (
    <>
      <PageHeader
        title="Settings"
        subtitle={
          isAdmin
            ? 'Connect systems, configure AI runtimes, and manage automatic pipelines. Changes reload immediately.'
            : 'Inspect connected systems and the action types available to agents.'
        }
      />

      <nav className="settings-nav" aria-label="Settings sections">
        {visibleTabs.map((tab) => (
          <a
            key={tab.id}
            href={tab.href}
            className={activeSection === tab.id ? 'settings-nav-item active' : 'settings-nav-item'}
            aria-current={activeSection === tab.id ? 'page' : undefined}
          >
            {tab.icon}
            <span>{tab.label}</span>
          </a>
        ))}
      </nav>

      <ExecutionHolds />
      {loadError && <ErrorNote error={loadError} />}
      {loading && <p className="muted">Loading settings…</p>}

      {!loading && (
        <>
          {activeSection === 'overview' && <OverviewTab config={config} connectors={connectors} isAdmin={isAdmin} />}
          {activeSection === 'integrations' && config && <IntegrationsTab config={config} onUpdated={handleUpdated} />}
          {activeSection === 'workflows' && config && <WorkflowsTab config={config} />}
          {activeSection === 'runtimes' && config && <RuntimesTab config={config} onUpdated={handleUpdated} />}
          {activeSection === 'pipeline' && config && <PipelineTab config={config} onUpdated={handleUpdated} />}
          {activeSection === 'context' && config && <ContextPacksTab repos={config.github.repos} />}
          {activeSection === 'actions' && <ActionsTab connectors={connectors} />}
          {activeSection === 'system' && config && <SystemTab config={config} onUpdated={handleUpdated} />}
        </>
      )}
    </>
  );
}
