import type { Action, ActionStatus, Actor, Agent, AuditEntry, Case, CaseSummary } from '@trimtab/core';
import type { Policy } from '@trimtab/policy';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

async function request<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    throw new ApiError(response.status, `Unexpected response from the server (${response.status})`);
  }
  if (!response.ok) {
    const message = (data as { error?: string } | null)?.error ?? response.statusText;
    throw new ApiError(response.status, message);
  }
  return data as T;
}

export type ChainStatus =
  | { ok: true; checked: number; lastSeq: number; lastHash: string }
  | { ok: false; checked: number; seq: number; reason: string };

export interface AuditPage {
  entries: AuditEntry[];
  nextAfterSeq: number;
}

export const api = {
  me: () => request<{ operator: Actor | null }>('GET', '/me'),
  policy: () => request<Policy>('GET', '/policy'),
  agents: () => request<Agent[]>('GET', '/agents'),
  cases: () => request<CaseSummary[]>('GET', '/cases'),
  case: (id: string) => request<Case>('GET', `/cases/${id}`),
  caseActions: (id: string) => request<Action[]>('GET', `/cases/${id}/actions`),
  actions: (status?: ActionStatus) => request<Action[]>('GET', status ? `/actions?status=${status}` : '/actions'),
  approve: (id: string, comment: string) => request<Action>('POST', `/actions/${id}/approve`, comment ? { comment } : {}),
  reject: (id: string, comment: string) => request<Action>('POST', `/actions/${id}/reject`, comment ? { comment } : {}),
  audit: (query: { afterSeq?: number; limit?: number; caseId?: string } = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    return request<AuditPage>('GET', `/audit?${params}`);
  },
  verify: () => request<ChainStatus>('GET', '/audit/verify'),
};
