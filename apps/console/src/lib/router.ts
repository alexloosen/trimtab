import { useSyncExternalStore } from 'react';

export type SettingsSection = 'overview' | 'integrations' | 'workflows' | 'runtimes' | 'pipeline' | 'context' | 'actions' | 'system';
const EDIT_TABS = ['capabilities', 'rules', 'tiers', 'budgets', 'spend', 'breakers', 'trust', 'guardrails', 'yaml'] as const;
export type PolicyEditTab = typeof EDIT_TABS[number];

export const POLICY_TOPICS = {
  check: 'Check a permission',
  capabilities: 'Agent permissions',
  rules: 'Approval rules',
  tiers: 'Risk tiers',
  budgets: 'Action and spending limits',
  breakers: 'Automatic pauses',
  trust: 'Earned trust',
  guardrails: 'Payload scanning',
  history: 'Version history',
  source: 'Raw source',
} as const;
export type PolicyTopic = keyof typeof POLICY_TOPICS;
export type PolicyRoute = { name: 'policy'; topic?: PolicyTopic; edit?: PolicyEditTab; agentId?: string; restore?: number; actionType?: string; incidentId?: string; fromAgent?: boolean };

const SETTINGS_SECTIONS = new Set<string>(['overview', 'integrations', 'workflows', 'runtimes', 'pipeline', 'context', 'actions', 'system']);
const POLICY_EDIT_TABS = new Set<string>(EDIT_TABS);

/** Hash-based routes, so the built console works as static files without server-side fallbacks. */
export type Route =
  | { name: 'cockpit' }
  | { name: 'inbox' }
  | { name: 'cases'; create?: boolean }
  | { name: 'case'; id: string; decision?: string }
  | { name: 'outbox' }
  | { name: 'agents' }
  | { name: 'agent'; id: string; access?: boolean }
  | { name: 'incidents' }
  | { name: 'incident'; id: string }
  | { name: 'users' }
  | { name: 'account' }
  | { name: 'audit'; event?: string }
  | PolicyRoute
  | { name: 'reports' }
  | { name: 'settings'; section: SettingsSection };

export function parseRoute(hash: string): Route {
  const raw = hash.replace(/^#\/?/, '');
  const qIndex = raw.indexOf('?');
  const pathPart = qIndex === -1 ? raw : raw.slice(0, qIndex);
  const queryPart = qIndex === -1 ? '' : raw.slice(qIndex + 1);
  const parts = pathPart.split('/').filter(Boolean);
  switch (parts[0]) {
    case 'home':
    case 'cockpit':
      return { name: 'cockpit' };
    case 'inbox':
      return { name: 'inbox' };
    case 'cases':
      return parts[1] ? { name: 'case', id: parts[1], decision: new URLSearchParams(queryPart).get('decision') ?? undefined }
        : { name: 'cases', create: new URLSearchParams(queryPart).has('new') };
    case 'outbox':
      return { name: 'outbox' };
    case 'agents':
      return parts[1] ? { name: 'agent', id: decodeURIComponent(parts[1]), access: parts[2] === 'access' } : { name: 'agents' };
    case 'incidents':
      return parts[1] ? { name: 'incident', id: parts[1] } : { name: 'incidents' };
    case 'users':
      return { name: 'users' };
    case 'account':
      return { name: 'account' };
    case 'audit':
      return { name: 'audit', event: new URLSearchParams(queryPart).get('event') ?? undefined };
    case 'policy': {
      const params = new URLSearchParams(queryPart);
      const topic = parts[1];
      if (topic === 'check') return {
        name: 'policy', topic, agentId: params.get('agent') || undefined, actionType: params.get('action') || undefined,
      };
      if (topic === 'restore') {
        const seq = Number(parts[2]);
        return Number.isSafeInteger(seq) && seq > 0 ? { name: 'policy', restore: seq } : { name: 'policy', topic: 'history' };
      }
      if (topic && Object.hasOwn(POLICY_TOPICS, topic)) return { name: 'policy', topic: topic as PolicyTopic };
      const rawEdit = params.get('edit');
      const edit = rawEdit && POLICY_EDIT_TABS.has(rawEdit) ? (rawEdit as PolicyEditTab) : undefined;
      const agentId = params.get('agent') || undefined;
      const incidentId = params.get('incident') || undefined;
      if (incidentId) return { name: 'policy', edit: edit ?? 'rules', incidentId };
      return { name: 'policy', edit, agentId, fromAgent: !!agentId && params.get('from') === 'agent' };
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
