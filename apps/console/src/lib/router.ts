import { useSyncExternalStore } from 'react';

export type SettingsSection = 'overview' | 'integrations' | 'runtimes' | 'pipeline' | 'actions' | 'system';

const SETTINGS_SECTIONS = new Set<string>(['overview', 'integrations', 'runtimes', 'pipeline', 'actions', 'system']);

/** Hash-based routes, so the built console works as static files without server-side fallbacks. */
export type Route =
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
  | { name: 'policy' }
  | { name: 'reports' }
  | { name: 'settings'; section: SettingsSection };

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean);
  switch (parts[0]) {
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
    case 'policy':
      return { name: 'policy' };
    case 'reports':
      return { name: 'reports' };
    case 'settings':
    case 'setup': {
      const sub = parts[1];
      const section: SettingsSection = sub && SETTINGS_SECTIONS.has(sub) ? (sub as SettingsSection) : 'overview';
      return { name: 'settings', section };
    }
    default:
      return { name: 'inbox' };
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
