export type StepRole = 'trigger' | 'worker' | 'write' | 'other';
export interface DiscoveredNode {
  id: string;
  identity: string;
  name: string;
  role: StepRole;
  disabled: boolean;
}

export interface DiscoveredWorkflow {
  id: string;
  name: string;
  active: boolean;
  revision: string;
  unavailableNodes: number;
  nodes: DiscoveredNode[];
}

export type StepMode = 'observe' | 'control' | 'govern';

export interface StepSelectionInput {
  workflowId: string;
  revision: string;
  nodeId: string;
  reporterId: string;
  step: string;
  mode: StepMode;
  actionType?: string;
}

export type StepCoverage = 'unverified' | 'observed' | 'controllable' | 'policy-enforced';
export interface WorkflowStep extends StepSelectionInput {
  id: string;
  workflowName: string;
  node: DiscoveredNode;
  status: 'draft' | 'tested' | 'active' | 'disconnected' | 'credential_changed';
  version: number;
  testedAt: string | null;
  coverage: StepCoverage;
  lastReport: string | null;
  caseId: string | null;
  actionId: string | null;
}

export interface WorkflowStepOverview {
  configured: boolean;
  actionTypes: string[];
  links: WorkflowStep[];
}

/** Node types and declared operations suggest wiring. Names, HTTP paths and expressions prove nothing. */
export function suggestStepRole(type: string, operation?: unknown, method?: unknown): StepRole {
  const name = type.split('.').at(-1)?.toLowerCase() ?? '';
  if (name.endsWith('trigger') || ['webhook', 'cron', 'interval'].includes(name)) return 'trigger';
  if (['agent', 'agenttool', 'chainllm', 'executeworkflow', 'executecommand', 'openai', 'anthropic'].includes(name)) return 'worker';
  if (name === 'httprequest' && typeof method === 'string' && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method.toUpperCase())) return 'write';
  if (['emailsend', 'sendemail', 'respondtowebhook'].includes(name)) return 'write';
  if (typeof operation === 'string' && /^(create|update|delete|append|insert|send|post|edit|add|upload|merge|remove|upsert)/i.test(operation)) {
    return 'write';
  }
  return 'other';
}

export function stepCoverage(active: boolean, reported: boolean, granted: boolean, executed: boolean): StepCoverage {
  if (!active || !reported) return 'unverified';
  if (!granted) return 'observed';
  return executed ? 'policy-enforced' : 'controllable';
}
