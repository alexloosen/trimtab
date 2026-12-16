import type {
  Action,
  WorkflowConnection,
  DiscoveredWorkflow,
  StepSelectionInput,
  WorkflowStep,
  WorkflowStepOverview,
  WorkflowMapping,
  Actor,
  ActionStatus,
  Agent,
  AgentAssignment,
  AgentRun,
  AgentRuntime,
  AuditAnchor,
  AuditEntry,
  Case,
  CaseArtifact,
  CaseDelivery,
  CaseHistory,
  ChangeStepControl,
  WorkerRequest,
  StepControl,
  CasePipeline,
  CaseSummary,
  ChainStatus,
  ChatLinkState,
  ChatChannel,
  AuditStatus,
  CockpitOverview,
  ConnectionTestResult,
  ConnectorActionTypeView,
  ConnectorOverviewView,
  ExecutionMode,
  ExternalRun,
  ContextPack,
  GithubConfigUpdate,
  GithubTestRequest,
  Incident,
  IncidentDetail,
  JsonObject,
  MailConfigUpdate,
  MailTestRequest,
  Message,
  ModelPricing,
  N8nConfigUpdate,
  N8nTestRequest,
  OutboxEntry,
  PipelineConfigUpdate,
  PlanReviewGate,
  PermissionCheck,
  PolicyCatalogView,
  PolicyRollbackResult,
  PolicySimulationResult,
  PolicyValidationResult,
  PolicyVersion,
  PolicyVersionWithSource,
  PostmortemText,
  PullRequestEvent,
  PullRequestInspection,
  PullRequestReviewVerdict,
  PullRequestWithEvents,
  Role,
  RoleConfigUpdate,
  RoleImprovementOverview,
  RoleImprovementProposal,
  RunOutputChunk,
  RuntimeAccess,
  RuntimeModelCatalog,
  RuntimesConfigUpdate,
  ShadowReport,
  Switches,
  TenantConfigOverview,
  TrackRecordWithRamp,
  User,
  UserStatus,
  VerificationArtifact,
} from '@trimtab/core';
import type { Pipeline } from '@trimtab/pipeline';
import type { Policy } from '@trimtab/policy';

export type {
  ConnectionTestResult as ConnectionCheck,
  ConnectorActionTypeView as ConnectorActionType,
  ConnectorOverviewView as ConnectorOverview,
  TenantConfigOverview,
};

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
    // Ignore storage errors.
  }
}

let onUnauthorized: () => void = () => {};

/** Called whenever the API answers 401, e.g. because the session expired; the app then shows the login. */
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  return (await requestWithStatus<T>(method, path, body)).data;
}

async function requestWithStatus<T>(method: Method, path: string, body?: unknown) {
  const response = await fetch(`/api${path}`, {
    method,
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
  const readinessHold = path === '/ready' && response.status === 503 && Array.isArray((data as { issues?: unknown } | null)?.issues);
  if (!response.ok && !readinessHold) {
    if (response.status === 401 && path !== '/auth/login') onUnauthorized();
    const message = (data as { error?: string } | null)?.error ?? response.statusText;
    throw new ApiError(response.status, message);
  }
  return { data: data as T, status: response.status };
}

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
  assigned: AgentAssignment | null;
}

export interface RunnerInfo {
  enabled: boolean;
  isolated?: boolean;
  repos: string[];
  runtimes: { id: AgentRuntime; name: string; setUp: boolean; access: RuntimeAccess | null; available: boolean }[];
  roles: {
    id: string;
    repository?: string;
    description: string;
    workspace: boolean;
    tools: string[];
    allow: string[];
    defaults: { runtime: AgentRuntime; model: string | null };
    assignment: EffectiveAssignment;
  }[];
  worksWith: ({ agentId: string; role: boolean } & EffectiveAssignment)[];
}

export interface WorksWith {
  runtime: AgentRuntime;
  model: string | null;
}

export interface SetupArea {
  name: string;
  state: 'on' | 'off';
  detail: string;
  settings: string[];
}

export interface CatalogEntry {
  connectorId: string;
  mode: ExecutionMode;
  type: string;
  description: string;
  readOnly: boolean;
  undoable: boolean;
  undo: { how: string; restores: boolean } | null;
}

export interface RollbackItem {
  action: Action;
  undo: {
    state: 'possible' | 'in progress' | 'undone' | 'not possible' | 'nothing to undo';
    reason: string | null;
    undoActionId: string | null;
    how: string | null;
    restores: boolean | null;
    accepts: string[];
  };
}

export interface AuditPage {
  entries: AuditEntry[];
  nextAfterSeq: number;
  nextBeforeSeq?: number;
}

export interface SettingUpdate {
  key: string;
  value: string | null;
}

export const api = {
  session: () => request<{ user: User; tenant: TenantRef; gateway?: boolean }>('GET', '/auth/session'),
  login: (tenant: string, userId: string, password: string) =>
    request<{ user: User; tenant: TenantRef }>('POST', '/auth/login', { ...(tenant ? { tenant } : {}), userId, password }),
  gatewayLogin: (tenant: string) => request<{ user: User; tenant: TenantRef }>('POST', '/auth/login', { tenant, gateway: true }),
  firstAdminNeeded: () => request<{ needed: boolean; gateway?: boolean }>('GET', '/auth/first-admin'),
  createFirstAdmin: (admin: { setupCode: string; id: string; displayName: string; password: string }) =>
    request<{ user: User; tenant: TenantRef }>('POST', '/auth/first-admin', admin),
  tenantSessions: () => request<{ tenant: TenantRef; user: User }[]>('GET', '/auth/tenants'),
  logout: () => request<{ ok: true }>('POST', '/auth/logout'),
  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: true }>('POST', '/auth/password', { currentPassword, newPassword }),
  chatLinks: () => request<ChatLinkState[]>('GET', '/auth/chat-links'),
  startChatLink: (channel: ChatChannel) =>
    request<{ id: string; code: string; expiresAt: string }>('POST', `/auth/chat-links/${channel}/start`),
  confirmChatLink: (channel: ChatChannel, id: string) =>
    request<{ ok: true }>('POST', `/auth/chat-links/${channel}/confirm`, { id }),
  removeChatLink: (channel: ChatChannel, userId?: string) =>
    request<{ ok: true }>('DELETE', `/${userId ? 'users/' + userId : 'auth'}/chat-links/${channel}`),
  setOwnContact: (contact: { email: string | null; notifyByEmail: boolean }) =>
    request<User>('POST', '/auth/contact', contact),

  users: () => request<User[]>('GET', '/users'),
  createUser: (id: string, displayName: string, role: Role) =>
    request<{ user: User; password?: string }>('POST', '/users', { id, displayName, role }),
  updateUser: (id: string, change: { role: Role } | { status: UserStatus }) => request<User>('PATCH', `/users/${id}`, change),
  resetPassword: (id: string) => request<{ user: User; password: string }>('POST', `/users/${id}/reset-password`),
  setContact: (id: string, contact: { email: string | null; notifyByEmail: boolean }) =>
    request<User>('POST', `/users/${id}/contact`, contact),

  agents: () => request<Agent[]>('GET', '/agents'),
  workflows: () => request<WorkflowConnection[]>('GET', '/workflows'),
  workflowSteps: () => request<WorkflowStepOverview>('GET', '/workflow-steps'),
  discoverWorkflows: () => request<DiscoveredWorkflow[]>('POST', '/workflow-steps/discover'),
  selectWorkflowStep: (selection: StepSelectionInput) => request<WorkflowStep>('POST', '/workflow-steps', selection),
  changeWorkflowStep: (link: WorkflowStep, operation: 'activate' | 'disconnect') =>
    request<WorkflowStep>('POST', `/workflow-steps/${link.id}/${operation}`, { version: link.version }),
  createWorkflow: (mapping: WorkflowMapping) => request<WorkflowConnection>('POST', '/workflows', mapping),
  addWorkflowApproval: (id: string, write: NonNullable<WorkflowMapping['write']>) =>
    request<WorkflowConnection>('POST', `/workflows/${id}/add-approval`, write),
  changeWorkflow: (id: string, operation: 'enable' | 'disconnect' | 'reconnect') =>
    request<WorkflowConnection>('POST', `/workflows/${id}/${operation}`),
  agent: (id: string) => request<Agent>('GET', `/agents/${id}`),
  trackRecord: (id: string) => request<TrackRecordWithRamp[]>('GET', `/agents/${id}/track-record`),
  registerAgent: (id: string, description: string, worksWith: WorksWith | null) =>
    request<{ agent: Agent; token: string }>('POST', '/agents', worksWith ? { id, description, worksWith } : { id, description }),
  pauseAgent: (id: string, reason: string) => request<Agent>('POST', `/agents/${id}/pause`, { reason }),
  resumeAgent: (id: string) => request<Agent>('POST', `/agents/${id}/resume`),
  rotateAgentToken: (id: string) => request<{ agent: Agent; token: string }>('POST', `/agents/${id}/rotate`),
  agentImprovements: (id: string) => request<RoleImprovementOverview>('GET', `/agents/${id}/improvements`),
  proposeRoleImprovement: (id: string, body: { minCount?: number; summary?: string; proposedMarkdown?: string } = {}) =>
    request<RoleImprovementProposal>('POST', `/agents/${id}/improvements`, body),
  approveRoleImprovement: (id: string, comment?: string) =>
    request<RoleImprovementProposal>('POST', `/role-improvements/${id}/approve`, comment ? { comment } : {}),
  rejectRoleImprovement: (id: string, comment?: string) =>
    request<RoleImprovementProposal>('POST', `/role-improvements/${id}/reject`, comment ? { comment } : {}),

  policy: () => request<Policy>('GET', '/policy'),
  checkPermission: (agentId: string, type: string, target: JsonObject) =>
    request<PermissionCheck>('POST', '/policy/check', { agentId, type, target }),
  policyCatalog: () => request<PolicyCatalogView>('GET', '/policy/catalog'),
  validatePolicy: (source: string) => request<PolicyValidationResult>('POST', '/policy/validate', { source }),
  simulatePolicy: (source: string, limit = 100) =>
    request<PolicySimulationResult>('POST', '/policy/simulate', { source, limit }),
  shadowReport: (limit = 50) => request<ShadowReport>('GET', `/policy/shadow-report?limit=${limit}`),
  activatePolicy: (source: string, replaces: number | null, reason: string) =>
    request<PolicyVersionWithSource>('POST', '/policy/activate', { source, replaces, reason }),
  rollbackPolicyVersion: (seq: number, body: { reason: string; mode: 'direct' | 'propose'; replaces: number }) =>
    request<PolicyRollbackResult>('POST', `/policy/versions/${seq}/rollback`, body),
  cockpit: () => request<CockpitOverview>('GET', '/cockpit'),
  contextPacks: (all = false) => request<ContextPack[]>('GET', all ? '/context-packs?all=true' : '/context-packs'),
  publishContextPack: (body: { name: string; repo?: string | null; description?: string; content: string }) =>
    request<ContextPack>('POST', '/context-packs', body),
  archiveContextPack: (name: string) => request<ContextPack>('DELETE', `/context-packs/${encodeURIComponent(name)}`),
  reportFile,
  policyVersions: () => request<PolicyVersion[]>('GET', '/policy/versions'),
  policyVersion: (seq: number) => request<PolicyVersionWithSource>('GET', `/policy/versions/${seq}`),
  proposePolicyChange: (source: string, summary: string, replaces: number) => request<Action>('POST', '/policy/changes', { source, summary, replaces }),
  outbox: () => request<OutboxEntry[]>('GET', '/outbox'),
  cases: () => request<CaseSummary[]>('GET', '/cases'),
  openCase: (body: { title: string; repository?: string; source?: string; externalRef?: string; url?: string; description?: string }) =>
    requestWithStatus<Case>('POST', '/cases', body),
  restartCase: (id: string, body: { agentId?: string; task?: string; repo?: string; clearQueued?: boolean } = {}) =>
    request<{ case: Case; rejectedQueuedCount: number; skippedTriggersCount: number; run: AgentRun | null }>('POST', `/cases/${id}/restart`, body),
  deleteCase: (id: string) =>
    request<{ deleted: true; id: string; number: number; title: string }>('DELETE', `/cases/${id}`),
  case: (id: string) => request<Case>('GET', `/cases/${id}`),
  checkTicket: (id: string) => request<Case>('POST', `/cases/${id}/ticket/check`, {}),
  closeTicket: (id: string, replyId: string, version: string) =>
    request<Action>('POST', `/cases/${id}/ticket/close`, { replyId, version }),
  reopenCase: (id: string, actionId: string) => request<Case>('POST', `/cases/${id}/reopen`, { actionId }),
  updateCaseLink: (id: string, body: { externalRef?: string | null; url?: string | null }) =>
    request<Case>('PATCH', `/cases/${id}`, body),
  caseArtifacts: (id: string) => request<CaseArtifact[]>('GET', `/cases/${id}/artifacts`),
  delivery: (id: string) => request<CaseDelivery>('GET', `/cases/${id}/delivery`),
  caseVerifications: (id: string) => request<VerificationArtifact[]>('GET', `/cases/${id}/verifications?summary=true`),
  verificationDetail: (id: string, artifact: string) => request<VerificationArtifact[]>('GET', `/cases/${id}/verifications?artifact=${artifact}`),
  caseActions: (id: string) => request<Action[]>('GET', `/cases/${id}/actions`),
  caseMessages: (id: string) => request<Message[]>('GET', `/cases/${id}/messages`),
  addCaseNote: (caseId: string, note: { text: string; startRole?: string; repo?: string }) =>
    request<{ message: Message; run: AgentRun | null }>('POST', `/cases/${caseId}/notes`, note),
  caseRuns: (id: string) => request<AgentRun[]>('GET', `/cases/${id}/runs`),
  caseHistory: (id: string) => request<CaseHistory>('GET', `/cases/${id}/history`),
  changeStepControl: (id: string, command: ChangeStepControl) => request<StepControl>('POST', `/cases/${id}/step-control`, command),
  externalRuns: (id: string) => request<ExternalRun[]>('GET', `/cases/${id}/external-runs`),
  confirmStopped: (run: ExternalRun, evidence: string) => request('POST',
    `/cases/${run.caseId}/external-runs/${run.id}/confirm-stopped`, { sequence: run.sequence, evidence }),
  requestWorkerCommand: (id: string, runId: string, input: WorkerRequest) =>
    request<Action>('POST', `/cases/${id}/external-runs/${runId}/commands`, input),
  runOutput: (runId: string) => request<{ runId: string; status: string; active: boolean; chunks: RunOutputChunk[] }>('GET', `/runs/${runId}/output`),
  streamRunOutput: (
    runId: string,
    handlers: { onChunk: (chunk: RunOutputChunk) => void; onDone: (status: string) => void; onError?: (error: Error) => void },
    signal?: AbortSignal,
  ): Promise<void> => {
    return (async () => {
      try {
        const response = await fetch(`/api/runs/${encodeURIComponent(runId)}/stream`, {
          headers: { 'x-trimtab-request': '1', 'x-trimtab-tenant': activeTenant, accept: 'text/event-stream' },
          signal,
        });
        if (!response.ok || !response.body) {
          throw new ApiError(response.status, `Stream failed (${response.status})`);
        }
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let currentEvent = 'message';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() ?? '';
          for (const rawLine of lines) {
            const line = rawLine.replace(/\r$/, '');
            if (line === '') {
              currentEvent = 'message';
            } else if (line.startsWith('event:')) {
              currentEvent = line.slice(6).trim();
            } else if (line.startsWith('data:')) {
              const payload = line.slice(5).trim();
              if (!payload) continue;
              const parsed: unknown = JSON.parse(payload);
              if (currentEvent === 'chunk') handlers.onChunk(parsed as RunOutputChunk);
              else if (currentEvent === 'done') handlers.onDone(String((parsed as { status?: string }).status ?? ''));
            }
          }
        }
      } catch (error) {
        if (signal?.aborted) return;
        handlers.onError?.(error instanceof Error ? error : new Error(String(error)));
      }
    })();
  },
  startRun: (caseId: string, run: { agentId: string; task: string; repo?: string; pr?: number; headSha?: string }) =>
    request<AgentRun>('POST', `/cases/${caseId}/runs`, run),
  cancelRun: (id: string) => request<AgentRun>('POST', `/runs/${id}/cancel`),
  runner: () => request<RunnerInfo>('GET', '/runner'),
  runnerModels: (refresh = false) =>
    request<Record<AgentRuntime, RuntimeModelCatalog>>('GET', refresh ? '/runner/models?refresh=true' : '/runner/models'),

  // Setup & structured configuration
  setup: () => request<{ connectors: ConnectorOverviewView[]; areas: SetupArea[] }>('GET', '/setup'),
  checkConnector: (id: string) => request<ConnectionTestResult>('POST', `/connectors/${id}/check`),
  config: () => request<TenantConfigOverview>('GET', '/config'),
  updateMailConfig: (body: MailConfigUpdate) => request<TenantConfigOverview>('PUT', '/config/mail', body),
  updateGithubConfig: (body: GithubConfigUpdate) => request<TenantConfigOverview>('PUT', '/config/github', body),
  updateN8nConfig: (body: N8nConfigUpdate) => request<TenantConfigOverview>('PUT', '/config/n8n', body),
  updateRuntimesConfig: (body: RuntimesConfigUpdate) => request<TenantConfigOverview>('PUT', '/config/runtimes', body),
  updatePipelineConfig: (body: PipelineConfigUpdate) => request<TenantConfigOverview>('PUT', '/config/pipeline', body),
  upsertRoleConfig: (id: string, body: RoleConfigUpdate) => request<TenantConfigOverview>('PUT', `/config/roles/${encodeURIComponent(id)}`, body),
  deleteRoleConfig: (id: string) => request<TenantConfigOverview>('DELETE', `/config/roles/${encodeURIComponent(id)}`),
  testMailConfig: (body: MailTestRequest) => request<ConnectionTestResult>('POST', '/config/mail/test', body),
  testGithubConfig: (body: GithubTestRequest) => request<ConnectionTestResult>('POST', '/config/github/test', body),
  testN8nConfig: (body: N8nTestRequest) => request<ConnectionTestResult>('POST', '/config/n8n/test', body),
  changeSettings: (changes: SettingUpdate[]) => request<unknown>('PUT', '/settings', { changes }),
  restartServer: () => request<{ restarting: true }>('POST', '/server/restart'),

  assignAgent: (agentId: string, assignment: { runtime: AgentRuntime; model: string | null; pricing: ModelPricing | null }) =>
    request<EffectiveAssignment>('PUT', `/agents/${agentId}/assignment`, assignment),
  assignAllAgents: (assignment: { runtime: AgentRuntime; model: string | null; pricing: ModelPricing | null; scope?: 'managed' | 'all' }) =>
    request<{ updated: string[]; runtime: AgentRuntime; model: string | null; pricing: ModelPricing | null }>('PUT', '/agents/assignment', assignment),
  casePipeline: (id: string) => request<CasePipeline>('GET', `/cases/${id}/pipeline`),
  pauseCasePipeline: (caseId: string) => request<CasePipeline>('POST', `/cases/${caseId}/pipeline/pause`),
  resumeCasePipeline: (caseId: string) => request<CasePipeline>('POST', `/cases/${caseId}/pipeline/resume`),
  switches: () => request<Switches>('GET', '/switches'),
  executionHolds: () => request<string[]>('GET', '/execution/holds'),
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
  proposeIncidentPolicyChange: (id: string, source: string, summary: string, replaces: number) =>
    request<Action>('POST', `/incidents/${id}/policy-changes`, { source, summary, replaces }),
  halt: (reason: string) => request<Switches>('POST', '/switches/halt', { reason }),
  releaseHalt: () => request<Switches>('POST', '/switches/halt/release'),
  pausePipeline: (reason: string) => request<Switches>('POST', '/switches/pipeline', { reason }),
  resumePipeline: () => request<Switches>('POST', '/switches/pipeline/release'),
  pipeline: () => request<{ enabled: boolean; pipeline: Pipeline | null }>('GET', '/pipeline'),
  pipelineCatalog: () => request<Record<string, Record<string, 'string' | 'boolean'>>>('GET', '/pipeline/catalog'),
  previewPipeline: (name: string, attributes: Record<string, string | boolean>, repo?: string) =>
    request<{ rule: string; agent: string; action?: string; disabled: boolean; context: { name: string; version: number; sha256: string }[] }[]>(
      'POST', '/pipeline/preview', { name, attributes, repo },
    ),
  casePullRequests: (id: string) => request<PullRequestWithEvents[]>('GET', `/cases/${id}/pull-requests`),
  inspectPullRequest: (id: string, patches = false) => request<PullRequestInspection>('GET', `/pull-requests/${id}/inspect?patches=${patches}`),
  submitPullRequestReview: (id: string, review: { verdict: PullRequestReviewVerdict; body: string; headSha?: string }) =>
    request<PullRequestEvent>('POST', `/pull-requests/${id}/review`, review),
  proposePullRequestMerge: (id: string, body: { method?: 'merge' | 'squash' | 'rebase' } = {}) =>
    request<Action>('POST', `/pull-requests/${id}/merge-proposal`, body),
  actions: (status?: ActionStatus) => request<Action[]>('GET', status ? `/actions?status=${status}` : '/actions'),
  inbox: () => request<Action[]>('GET', '/actions?status=queued&readyOnly=true'),
  actionReviewGate: (id: string) => request<PlanReviewGate>('GET', `/actions/${id}/review-gate`),
  approve: (id: string, revision: number, comment: string) => request<Action>('POST', `/actions/${id}/approve`, { revision, comment: comment || undefined }),
  reconcileAction: (id: string, input: { attemptId: string; outcome: 'observed' | 'absent'; note: string }) =>
    request<Action>('POST', `/actions/${id}/reconcile`, input),
  reject: (id: string, revision: number, comment: string) => request<Action>('POST', `/actions/${id}/reject`, { revision, comment: comment || undefined }),
  amend: (id: string, change: { target?: JsonObject; payload?: JsonObject; comment?: string }) =>
    request<Action>('POST', `/actions/${id}/amend`, change),
  audit: (query: { afterSeq?: number; beforeSeq?: number; order?: 'asc' | 'desc'; limit?: number; caseId?: string; eventType?: string; actorId?: string } = {}) => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) if (value !== undefined && value !== '') params.set(key, String(value));
    return request<AuditPage>('GET', `/audit?${params}`);
  },
  readiness: () => request<{ ready: boolean; issues: string[] }>('GET', '/ready'),
  auditStatus: () => request<AuditStatus>('GET', '/audit/status'),
  verify: () => request<ChainStatus>('GET', '/audit/verify'),
  anchor: () => request<{ anchor: AuditAnchor | null }>('POST', '/audit/anchor'),
};

export type { Actor };
