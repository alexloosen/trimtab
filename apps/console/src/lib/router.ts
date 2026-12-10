import { useSyncExternalStore } from 'react';

export type SettingsSection = 'overview' | 'integrations' | 'runtimes' | 'pipeline' | 'context' | 'actions' | 'system';
export type PolicyEditTab = 'capabilities' | 'rules' | 'budgets' | 'yaml';

const SETTINGS_SECTIONS = new Set<string>(['overview', 'integrations', 'runtimes', 'pipeline', 'context', 'actions', 'system']);
const POLICY_EDIT_TABS = new Set<string>(['capabilities', 'rules', 'budgets', 'yaml']);

/** Hash-based routes, so the built console works as static files without server-side fallbacks. */
export type Route =
  | { name: 'cockpit' }
  | { name: 'inbox' }
  | { name: 'cases' }
  | { name: 'case'; id: string }
  | { name: 'outbox' }
  | { name: 'agents' }
  | { name: 'agent'; id: string }
  | { name: 'incidents' }
  | { name: 'incident'; id: string }
  | { name: 'users' }
  | { name: 'account' }
  | { name: 'audit' }
  | { name: 'policy'; edit?: PolicyEditTab; agentId?: string }
  | { name: 'reports' }
  | { name: 'settings'; section: SettingsSection };

export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '');
  const qIndex = raw.indexOf('?');
  const pathPart = qIndex === -1 ? raw : raw.slice(0, qIndex);
  const queryPart = qIndex === -1 ? '' : raw.slice(qIndex + 1);
  const parts = pathPart.split('/').filter(Boolean);
  switch (parts[0]) {
    case 'cockpit':
      return { name: 'cockpit' };
    case 'inbox':
      return { name: 'inbox' };
    case 'cases':
      return parts[1] ? { name: 'case', id: parts[1] } : { name: 'cases' };
    case 'outbox':
      return { name: 'outbox' };
    case 'agents':
      return parts[1] ? { name: 'agent', id: decodeURIComponent(parts[1]) } : { name: 'agents' };
    case 'incidents':
      return parts[1] ? { name: 'incident', id: parts[1] } : { name: 'incidents' };
    case 'users':
      return { name: 'users' };
    case 'account':
      return { name: 'account' };
    case 'audit':
      return { name: 'audit' };
    case 'policy': {
      const params = new URLSearchParams(queryPart);
      const rawEdit = params.get('edit');
      const edit = rawEdit && POLICY_EDIT_TABS.has(rawEdit) ? (rawEdit as PolicyEditTab) : undefined;
      const agentId = params.get('agent') || undefined;
      return { name: 'policy', ...(edit ? { edit } : {}), ...(agentId ? { agentId } : {}) };
    }
    case 'reports':
      return { name: 'reports' };
    case 'settings':
    case 'setup': {
      const sub = parts[1];
      const section: SettingsSection = sub && SETTINGS_SECTIONS.has(sub) ? (sub as SettingsSection) : 'overview';
      return { name: 'settings', section };
    }
    default:
      return { name: 'cockpit' };
  }
}

function subscribeToHash(onChange: () => void) {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}

export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribeToHash, () => window.location.hash);
  return parseRoute(hash);
}
