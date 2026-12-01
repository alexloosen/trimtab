import type {
  Action,
  Actor,
  ActionStatus,
  Agent,
  AgentAssignment,
  AgentRun,
  AgentRuntime,
  AuditAnchor,
  AuditEntry,
  Case,
  Incident,
  IncidentDetail,
  CasePipeline,
  CaseSummary,
  ChainStatus,
  JsonObject,
  Message,
  ModelPricing,
  PolicyVersion,
  PolicyVersionWithSource,
  PostmortemText,
  PullRequestWithEvents,
  RiskTier,
  RuntimeAccess,
  OutboxEntry,
  Role,
  Switches,
  TrackRecordWithRamp,
  User,
  UserStatus,
} from '@trimtab/core';
import type { Pipeline } from '@trimtab/pipeline';
import type { Policy } from '@trimtab/policy';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** A tenant as the console shows it (ADR 0022). */
export interface TenantRef {
  id: string;
  name: string;
}

const TENANT_KEY = 'trimtab.tenant';

function storedTenant(): string {
  try {
    return localStorage.getItem(TENANT_KEY) || 'default';
  } catch {
    // Storage can be blocked; the default tenant works without it.
    return 'default';
  }
}

let activeTenant = storedTenant();

/** The tenant every request works in; the server picks that tenant's session cookie. */
export function activeTenantId(): string {
  return activeTenant;
}

/** Switches the tenant requests work in, and remembers it for the next visit. */
export function setActiveTenant(id: string): void {
  activeTenant = id;
  try {
    localStorage.setItem(TENANT_KEY, id);
  } catch {
    // Remembering is a convenience; without storage the console asks again after a reload.
  }
}

let onUnauthorized: () => void = () => {};

/** Called whenever the API answers 401, e.g. because the session expired; the app then shows the login. */
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

async function request<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/api${path}`, {
    method,
    // The server requires this header on state-changing requests from browsers (CSRF protection).
    headers: {
      'x-trimtab-request': '1',
      'x-trimtab-tenant': activeTenant,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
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
    if (response.status === 401 && path !== '/auth/login') onUnauthorized();
    const message = (data as { error?: string } | null)?.error ?? response.statusText;
    throw new ApiError(response.status, message);
  }
  return data as T;
}

/**
 * A report as a file (ADR 0025). Fetched with the tenant header like every request, so the console
 * shows or saves it from a blob instead of pointing a link at the API.
 */
async function reportFile(from: string, to: string, format: 'html' | 'pdf'): Promise<{ blob: Blob; sha256: string }> {
  const query = new URLSearchParams({ from, to, format });
  const response = await fetch(`/api/reports?${query}`, { headers: { 'x-trimtab-request': '1', 'x-trimtab-tenant': activeTenant } });
  if (!response.ok) {
    if (response.status === 401) onUnauthorized();
    const data = (await response.json().catch(() => null)) as { error?: string } | null;
    throw new ApiError(response.status, data?.error ?? response.statusText);
  }
  return { blob: await response.blob(), sha256: response.headers.get('x-report-sha256') ?? '' };
}

/** What an agent works with (ADR 0028): an admin's assignment, or its role file's runtime and model. */
export interface EffectiveAssignment {
  runtime: AgentRuntime;
  model: string | null;
  pricing: ModelPricing | null;
  /** Null where the role file decides. */
  assigned: AgentAssignment | null;
}

export interface RunnerInfo {
  enabled: boolean;
  /**
   * Every runtime: whether it is set up on this server, how it authenticates (ADR 0032), and so
   * whether it is available: set up and with a key, a login or a cloud.
   */
  runtimes: { id: AgentRuntime; name: string; setUp: boolean; access: RuntimeAccess | null; available: boolean }[];
  roles: {
    id: string;
    description: string;
    workspace: boolean;
    tools: string[];
    allow: string[];
    defaults: { runtime: AgentRuntime; model: string | null };
    assignment: EffectiveAssignment;
  }[];
  /** Every agent with a role or an assignment; agents without a role run outside Trimtab. */
  worksWith: ({ agentId: string; role: boolean } & EffectiveAssignment)[];
}

/** What an agent runs on, given when it is registered (ADR 0028). */
export interface WorksWith {
  runtime: AgentRuntime;
  model: string | null;
}

/** An action type on the setup page: its contract, where it goes, and what the policy does with it. */
export interface ConnectorActionType {
  type: string;
  description: string;
  readOnly: boolean;
  undo: { how: string; restores: boolean } | null;
  /** Where it goes in the connected system, e.g. an n8n webhook path. */
  route: string | null;
  target: JsonObject;
  payload: JsonObject;
  /** What the active policy does with it in general; rules for some agents or targets may differ. */
  policy: { tier: RiskTier; decision: 'allow' | 'queue' | 'deny'; reason: string; rule: string };
  /** The agents the policy lets propose it; null if it grants every type to every agent. */
  grantedTo: string[] | null;
}

export interface ConnectorOverview {
  id: string;
  name: string;
  /** False for the simulated outbox. */
  real: boolean;
  details: { label: string; value: string }[];
  checkable: boolean;
  types: ConnectorActionType[];
}

/** One part of the tenant's configuration besides the connectors, e.g. inbound mail. */
export interface SetupArea {
  name: string;
  state: 'on' | 'off';
  detail: string;
  /** The settings that change it, by their environment names. */
  settings: string[];
}

export interface ConnectionCheck {
  ok: boolean;
  detail: string;
  checkedAt: string;
}

/** An action type, and whether and how Trimtab can undo it once it is carried out (ADRs 0017, 0027). */
export interface CatalogEntry {
  type: string;
  description: string;
  readOnly: boolean;
  undoable: boolean;
  /** Null if it can't be undone. `restores` is false for a counter-action, e.g. a retraction mail. */
  undo: { how: string; restores: boolean } | null;
}

/** An executed action of a case and how far undoing it got. */
export interface RollbackItem {
  action: Action;
  undo: {
    state: 'possible' | 'in progress' | 'undone' | 'not possible' | 'nothing to undo';
    reason: string | null;
    undoActionId: string | null;
    how: string | null;
    restores: boolean | null;
    /** What a person may add when undoing, e.g. `body` for a retraction's text. */
    accepts: string[];
  };
}

export interface AuditPage {
  entries: AuditEntry[];
  nextAfterSeq: number;
}

export const api = {
  session: () => request<{ user: User; tenant: TenantRef }>('GET', '/auth/session'),
  login: (tenant: string, userId: string, password: string) =>
    request<{ user: User; tenant: TenantRef }>('POST', '/auth/login', { ...(tenant ? { tenant } : {}), userId, password }),
  firstAdminNeeded: () => request<{ needed: boolean }>('GET', '/auth/first-admin'),
  createFirstAdmin: (admin: { setupCode: string; id: string; displayName: string; password: string }) =>
    request<{ user: User; tenant: TenantRef }>('POST', '/auth/first-admin', admin),
  /** The tenants this browser is logged in to. */
  tenantSessions: () => request<{ tenant: TenantRef; user: User }[]>('GET', '/auth/tenants'),
  logout: () => request<{ ok: true }>('POST', '/auth/logout'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: true }>('POST', '/auth/password', { currentPassword, newPassword }),
  setOwnContact: (contact: { email: string | null; notifyByEmail: boolean }) => request<User>('POST', '/auth/contact', contact),

  users: () => request<User[]>('GET', '/users'),
  createUser: (id: string, displayName: string, role: Role) =>
    request<{ user: User; password: string }>('POST', '/users', { id, displayName, role }),
  updateUser: (id: string, change: { role: Role } | { status: UserStatus }) => request<User>('PATCH', `/users/${id}`, change),
  resetPassword: (id: string) => request<{ user: User; password: string }>('POST', `/users/${id}/reset-password`),
  setContact: (id: string, contact: { email: string | null; notifyByEmail: boolean }) =>
    request<User>('POST', `/users/${id}/contact`, contact),

  agents: () => request<Agent[]>('GET', '/agents'),
  agent: (id: string) => request<Agent>('GET', `/agents/${id}`),
  trackRecord: (id: string) => request<TrackRecordWithRamp[]>('GET', `/agents/${id}/track-record`),
  registerAgent: (id: string, description: string, worksWith: WorksWith | null) =>
    request<{ agent: Agent; token: string }>('POST', '/agents', worksWith ? { id, description, worksWith } : { id, description }),
  pauseAgent: (id: string, reason: string) => request<Agent>('POST', `/agents/${id}/pause`, { reason }),
  resumeAgent: (id: string) => request<Agent>('POST', `/agents/${id}/resume`),
  rotateAgentToken: (id: string) => request<{ agent: Agent; token: string }>('POST', `/agents/${id}/rotate`),

  policy: () => request<Policy>('GET', '/policy'),
  reportFile,
  policyVersions: () => request<PolicyVersion[]>('GET', '/policy/versions'),
  policyVersion: (seq: number) => request<PolicyVersionWithSource>('GET', `/policy/versions/${seq}`),
  proposePolicyChange: (source: string, summary: string) => request<Action>('POST', '/policy/changes', { source, summary }),
  outbox: () => request<OutboxEntry[]>('GET', '/outbox'),
  cases: () => request<CaseSummary[]>('GET', '/cases'),
  case: (id: string) => request<Case>('GET', `/cases/${id}`),
  caseActions: (id: string) => request<Action[]>('GET', `/cases/${id}/actions`),
  caseMessages: (id: string) => request<Message[]>('GET', `/cases/${id}/messages`),
  caseRuns: (id: string) => request<AgentRun[]>('GET', `/cases/${id}/runs`),
  startRun: (caseId: string, run: { agentId: string; task: string }) => request<AgentRun>('POST', `/cases/${caseId}/runs`, run),
  cancelRun: (id: string) => request<AgentRun>('POST', `/runs/${id}/cancel`),
  runner: () => request<RunnerInfo>('GET', '/runner'),
  setup: () => request<{ connectors: ConnectorOverview[]; areas: SetupArea[] }>('GET', '/setup'),
  checkConnector: (id: string) => request<ConnectionCheck>('POST', `/connectors/${id}/check`),
  settings: () => request<SettingsOverview>('GET', '/settings'),
  changeSettings: (changes: SettingUpdate[]) => request<SettingsOverview>('PUT', '/settings', { changes }),
  restartServer: () => request<{ restarting: true }>('POST', '/server/restart'),
  assignAgent: (agentId: string, assignment: { runtime: AgentRuntime; model: string | null; pricing: ModelPricing | null }) =>
    request<EffectiveAssignment>('PUT', `/agents/${agentId}/assignment`, assignment),
  casePipeline: (id: string) => request<CasePipeline>('GET', `/cases/${id}/pipeline`),
  pauseCasePipeline: (caseId: string) => request<CasePipeline>('POST', `/cases/${caseId}/pipeline/pause`),
  resumeCasePipeline: (caseId: string) => request<CasePipeline>('POST', `/cases/${caseId}/pipeline/resume`),
  switches: () => request<Switches>('GET', '/switches'),
  catalog: () => request<CatalogEntry[]>('GET', '/catalog'),
  rollbackPlan: (caseId: string) => request<RollbackItem[]>('GET', `/cases/${caseId}/rollback`),
  rollback: (caseId: string, reason: string, options: { from?: string; payload?: JsonObject } = {}) =>
    request<RollbackItem[]>('POST', `/cases/${caseId}/rollback`, { reason, ...options }),
  undo: (actionId: string, reason: string, payload?: JsonObject) =>
    request<Action>('POST', `/actions/${actionId}/undo`, { reason, ...(payload ? { payload } : {}) }),
  incidents: (unresolved = false) => request<Incident[]>('GET', unresolved ? '/incidents?unresolved=true' : '/incidents'),
  incident: (id: string) => request<IncidentDetail>('GET', `/incidents/${id}`),
  openIncident: (incident: { title: string; summary: string; agentId?: string; pauseAgent?: boolean; caseIds?: string[] }) =>
    request<IncidentDetail>('POST', '/incidents', incident),
  noteIncident: (id: string, text: string) => request<IncidentDetail>('POST', `/incidents/${id}/notes`, { text }),
  containIncident: (id: string) => request<IncidentDetail>('POST', `/incidents/${id}/contain`),
  resolveIncident: (id: string, resolution: string, release: boolean) =>
    request<IncidentDetail>('POST', `/incidents/${id}/resolve`, { resolution, release }),
  postmortemDraft: (id: string) => request<PostmortemText>('GET', `/incidents/${id}/postmortem/draft`),
  writePostmortem: (id: string, text: PostmortemText) => request<IncidentDetail>('POST', `/incidents/${id}/postmortem`, text),
  proposeIncidentPolicyChange: (id: string, source: string, summary: string) =>
    request<Action>('POST', `/incidents/${id}/policy-changes`, { source, summary }),
  halt: (reason: string) => request<Switches>('POST', '/switches/halt', { reason }),
  releaseHalt: () => request<Switches>('POST', '/switches/halt/release'),
  pausePipeline: (reason: string) => request<Switches>('POST', '/switches/pipeline', { reason }),
  resumePipeline: () => request<Switches>('POST', '/switches/pipeline/release'),
  pipeline: () => request<{ enabled: boolean; pipeline: Pipeline | null }>('GET', '/pipeline'),
  casePullRequests: (id: string) => request<PullRequestWithEvents[]>('GET', `/cases/${id}/pull-requests`),
  actions: (status?: ActionStatus) => request<Action[]>('GET', status ? `/actions?status=${status}` : '/actions'),
  approve: (id: string, comment: string) => request<Action>('POST', `/actions/${id}/approve`, comment ? { comment } : {}),
  reject: (id: string, comment: string) => request<Action>('POST', `/actions/${id}/reject`, comment ? { comment } : {}),
  amend: (id: string, change: { target?: JsonObject; payload?: JsonObject; comment?: string }) =>
    request<Action>('POST', `/actions/${id}/amend`, change),
  audit: (query: { afterSeq?: number; limit?: number; caseId?: string } = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined) params.set(key, String(value));
    return request<AuditPage>('GET', `/audit?${params}`);
  },
  verify: () => request<ChainStatus>('GET', '/audit/verify'),
  anchor: () => request<{ anchor: AuditAnchor | null }>('POST', '/audit/anchor'),
};

/** How a setting is entered (ADR 0031). */
export type SettingKind =
  | { type: 'text' }
  | { type: 'number' }
  | { type: 'secret' }
  | { type: 'choice'; options: string[] }
  | { type: 'set'; options: string[]; none: string };

interface Changed {
  changedBy: Actor;
  changedAt: string;
}

export interface SettingView {
  key: string;
  area: string;
  label: string;
  kind: SettingKind;
  help?: string;
  /** What the console set: the value, or for a secret only that it is set. */
  console: (({ value: string } | { secret: true }) & Changed) | null;
  /** What the environment or the tenant's file says; for a secret, `set` or null. */
  base: string | null;
}

export interface DocumentView {
  console: ({ text: string } & Changed) | null;
  base: { file: string; text: string } | null;
}

export interface SettingsOverview {
  secretsEnabled: boolean;
  /** Changed since the server started: applies on restart. */
  pending: boolean;
  /** When the running server started; it changes once a restart is done. */
  startedAt: string;
  /** Whether the server can be restarted from here. */
  restartable: boolean;
  settings: SettingView[];
  variables: ({ name: string } & Changed)[];
  n8n: DocumentView;
  pipeline: DocumentView;
  roles: ({ id: string } & DocumentView)[];
}

/** A new value, or null to go back to the environment or the tenant's file. */
export interface SettingUpdate {
  key: string;
  value: string | null;
}
