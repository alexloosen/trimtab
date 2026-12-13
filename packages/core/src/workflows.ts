import type { N8nActionTypeConfig } from './contracts.ts';
import { ValidationError } from './errors.ts';
import { scanPayloadForGuardrails } from './guardrails.ts';

export const WORKFLOW_WRITE = 'workflow.write';
export const WORKFLOW_WEBHOOK = '/webhook/trimtab-workflow-write';
export const WORKFLOW_ACTION: N8nActionTypeConfig = {
  type: WORKFLOW_WRITE, webhook: WORKFLOW_WEBHOOK, description: 'Record a guided workflow write in the test ledger.',
  target: { type: 'object', required: ['connectionId', 'reference', 'step'], properties: {
    connectionId: { type: 'string' }, reference: { type: 'string' }, step: { type: 'string' },
  }, additionalProperties: false },
  payload: { type: 'object', required: ['revision', 'amount', 'fields', 'expiresAt', 'executorOrigin'], properties: {
    executorOrigin: { type: 'string' },
    revision: { type: 'integer' }, amount: { type: 'number' }, fields: { type: 'object' }, expiresAt: { type: 'string' },
  }, additionalProperties: false },
};

export interface WorkflowMapping {
  name: string;
  reporterId: string;
  reference: string;
  title: string;
  source?: string;
  fields: string[];
  write?: { step: string; revision: string; amount: string; threshold: number; timeoutMinutes: number };
}

export interface WorkflowConnection extends WorkflowMapping {
  id: string;
  status: 'unverified' | 'observing' | 'awaiting_executor' | 'enabled' | 'disconnected' | 'credential_changed';
  lastProbe: string | null;
  lastReport: string | null;
  executorOrigin: string | null;
  issue: string | null;
  openRuns: number;
  pendingActions: number;
  coverage: string[];
}

export interface WorkflowInput {
  reference: string;
  title: string;
  url?: string;
  fields: Record<string, string | number | boolean>;
  revision?: number;
  amount?: number;
}

export const WORKFLOW_EVENTS = ['progress', 'waiting', 'succeeded', 'failed', 'cancelled'] as const;
export type WorkflowEvent = (typeof WORKFLOW_EVENTS)[number];

export function selectedFields(mapping: WorkflowMapping): string[] {
  return [...new Set([mapping.reference, mapping.title, ...(mapping.source ? [mapping.source] : []), ...mapping.fields,
    ...(mapping.write ? [mapping.write.revision, mapping.write.amount] : [])])];
}

function safeText(value: string) {
  if (!value.trim() || value !== value.trim() || /[\p{Cc}\p{Cf}]|\S+@\S+|\bbearer\s+|(?:password|token|secret|api[-_ ]?key)\s*[:=]|:\/\/\S+[?#]/iu.test(value) ||
      scanPayloadForGuardrails({ target: {}, payload: { value } }).length) {
    throw new ValidationError('Use non-empty, public fields without credentials, private data or tracking parameters.');
  }
  return value;
}

export function validateMapping(mapping: WorkflowMapping) {
  safeText(mapping.name);
  if (mapping.write) safeText(mapping.write.step);
  for (const field of selectedFields(mapping)) {
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(field) ||
        /token|password|secret|credential|authorization|cookie|email|phone|api[_-]?key|constructor|prototype/i.test(field)) {
      throw new ValidationError('Choose simple, non-sensitive column names.');
    }
  }
  if (mapping.write && new Set([mapping.reference, mapping.write.amount, mapping.write.revision]).size !== 3) {
    throw new ValidationError('Select distinct reference, amount and revision fields.');
  }
}

/** The preview and server share an allowlist. Extra columns in a local sample never leave the browser. */
export function workflowInput(mapping: WorkflowMapping, sample: Record<string, unknown>): WorkflowInput {
  validateMapping(mapping);
  function scalar(key: string) {
    const value = Object.hasOwn(sample, key) ? sample[key] : undefined;
    if (typeof value === 'string' && value.length <= 160) return safeText(value);
    if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
    throw new ValidationError(`Missing or invalid field “${key}”. Choose a short, public value.`);
  }
  const key = scalar(mapping.reference);
  if (typeof key === 'boolean' || (typeof key === 'number' && !Number.isSafeInteger(key)) ||
      !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,99}$/.test(String(key))) {
    throw new ValidationError('Use a stable reference of up to 100 letters, digits, dots, colons, underscores or hyphens.');
  }
  const input: WorkflowInput = { reference: String(key), title: String(scalar(mapping.title)),
    fields: Object.fromEntries(mapping.fields.map(field => [field, scalar(field)])) };
  if (mapping.source) {
    const url = String(scalar(mapping.source));
    const parsed = URL.canParse(url) ? new URL(url) : null;
    if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
      throw new ValidationError('Select a public HTTPS source link without credentials, query or fragment.');
    }
    input.url = parsed.href;
  }
  if (mapping.write) {
    const revision = String(scalar(mapping.write.revision));
    const amount = String(scalar(mapping.write.amount));
    if (!/^[1-9]\d{0,9}$/.test(revision) || Number(revision) > 2147483647) throw new ValidationError('Revision must be a positive whole number.');
    if (!/^\d{1,12}(?:\.\d{1,2})?$/.test(amount)) throw new ValidationError('Amount must be non-negative with up to two decimals.');
    input.revision = Number(revision);
    input.amount = Number(amount);
  }
  return input;
}
