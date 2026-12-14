import type { Action, Actor, AgentRuntime, PolicyVersionWithSource, PullRequestWithEvents, RiskTier, RuntimeAccess } from './domain.ts';

/** Browser-safe JSON Schema object shape shared by connector contracts and the console. */
export type SchemaObject = Record<string, unknown>;

/** Where an effective setting or secret currently comes from. */
export type ConfigSource = 'console' | 'env' | 'file' | 'none';

/** Outcome of testing a connection (live connector or dry-run from form inputs). */
export interface ConnectionTestResult {
  ok: boolean;
  detail: string;
  checkedAt: string;
}

/** An action type as presented in the console: contract, routing, policy decision, and undo behavior. */
export interface ConnectorActionTypeView {
  type: string;
  description: string;
  readOnly: boolean;
  undo: { how: string; restores: boolean } | null;
  route: string | null;
  target: SchemaObject;
  payload: SchemaObject;
  policy: { tier: RiskTier; decision: 'allow' | 'queue' | 'deny'; reason: string; rule: string };
  grantedTo: string[] | null;
}

export interface ConnectorOverviewView {
  id: string;
  name: string;
  real: boolean;
  details: { label: string; value: string }[];
  checkable: boolean;
  types: ConnectorActionTypeView[];
}

export interface SmtpConfigView {
  enabled: boolean;
  configured: boolean;
  source: ConfigSource;
  host: string;
  port: number | null;
  secure: boolean | null;
  user: string;
  hasPassword: boolean;
  passwordSource: ConfigSource;
  from: string;
  simulateAgents: boolean;
}

export interface ImapConfigView {
  enabled: boolean;
  configured: boolean;
  source: ConfigSource;
  host: string;
  port: number | null;
  secure: boolean | null;
  user: string;
  hasPassword: boolean;
  passwordSource: ConfigSource;
  mailbox: string;
  draftsMailbox: string;
  pollSeconds: number | null;
  opensCases: boolean;
}

export interface MailConfigView {
  smtp: SmtpConfigView;
  imap: ImapConfigView;
}

export interface GithubConfigView {
  enabled: boolean;
  configured: boolean;
  source: ConfigSource;
  hasToken: boolean;
  tokenSource: ConfigSource;
  repos: string[];
  pollSeconds: number | null;
  apiUrl: string;
  gitUrl: string;
  workspaceDir: string;
  syncIssues: boolean;
  issueLabels: string[];
}

export interface N8nActionTypeConfig {
  type: string;
  description: string;
  target: SchemaObject;
  payload: SchemaObject;
  webhook: string;
  undo?: string;
  undoHow?: string;
  undoRestores?: boolean;
  readOnly?: boolean;
}

export interface N8nConfigView {
  enabled: boolean;
  configured: boolean;
  source: ConfigSource;
  baseUrl: string;
  hasSecret: boolean;
  secretSource: ConfigSource;
  hasToken: boolean;
  tokenSource: ConfigSource;
  timeoutSeconds: number;
  types: N8nActionTypeConfig[];
  rawYaml: string | null;
  baseFile: string | null;
  usesSecretReference: boolean;
}

export interface RuntimeProviderConfigView {
  id: AgentRuntime;
  name: string;
  enabled: boolean;
  available: boolean;
  access: RuntimeAccess | null;
  hasApiKey: boolean;
  apiKeySource: ConfigSource;
  command: string;
}

export interface RuntimesConfigView {
  isolated?: boolean;
  enabled: AgentRuntime[];
  providers: RuntimeProviderConfigView[];
  limits: {
    concurrency: number;
    timeoutMinutes: number;
    maxBudgetUsd: number | null;
  };
}

/** Deterministic action a pipeline rule can propose directly without launching an LLM run. */
export interface PipelineProposeConfig {
  type: 'pr.merge';
  agent: string;
  reason: string;
  method?: 'merge' | 'squash' | 'rebase';
}

export interface PipelineRuleConfig {
  name: string;
  stage: string;
  on: string;
  when?: Record<string, string | boolean | readonly (string | boolean)[]>;
  run?: string;
  task?: string;
  propose?: PipelineProposeConfig;
}

export interface PipelineConfigView {
  enabled: boolean;
  active: boolean;
  runnerRequired: boolean;
  source: ConfigSource;
  id: string | null;
  version: string | null;
  description: string | null;
  maxRunsPerCase: number | null;
  maxUsdPerDay: number | null;
  rules: PipelineRuleConfig[];
  rawYaml: string | null;
  baseFile: string | null;
}

export interface RoleConfigView {
  id: string;
  source: 'console' | 'file' | 'override';
  baseFile: string | null;
  description: string;
  tools: string[];
  allow: string[];
  workspace: boolean;
  runtime: AgentRuntime;
  model: string | null;
  instructions: string;
  rawMarkdown: string;
}

export interface VariableRefView {
  name: string;
  changedBy: Actor;
  changedAt: string;
}

export interface SystemConfigView {
  tenantId: string;
  isDefaultTenant: boolean;
  startedAt: string;
  secretsEnabled: boolean;
  liveReload: boolean;
  restartable: boolean;
  pendingRestart: boolean;
  publicUrl: string;
  anchorMinutes: number;
}

/** Structured tenant configuration returned by `GET /api/config` for admins. */
export interface TenantConfigOverview {
  mail: MailConfigView;
  github: GithubConfigView;
  n8n: N8nConfigView;
  runtimes: RuntimesConfigView;
  pipeline: PipelineConfigView;
  roles: RoleConfigView[];
  variables: VariableRefView[];
  connectors: ConnectorOverviewView[];
  system: SystemConfigView;
}

export interface MailConfigUpdate {
  smtp?: {
    enabled?: boolean;
    host?: string;
    port?: number | null;
    secure?: boolean | null;
    user?: string;
    password?: string | null;
    from?: string;
    simulateAgents?: boolean;
  };
  imap?: {
    enabled?: boolean;
    host?: string;
    port?: number | null;
    secure?: boolean | null;
    user?: string;
    password?: string | null;
    mailbox?: string;
    draftsMailbox?: string;
    pollSeconds?: number | null;
    opensCases?: boolean;
  };
}

export interface GithubConfigUpdate {
  enabled?: boolean;
  token?: string | null;
  repos?: string[];
  pollSeconds?: number | null;
  apiUrl?: string;
  gitUrl?: string;
  syncIssues?: boolean;
  issueLabels?: string[];
}

export interface N8nConfigUpdate {
  enabled?: boolean;
  baseUrl?: string;
  secret?: string | null;
  token?: string | null;
  timeoutSeconds?: number | null;
  types?: N8nActionTypeConfig[];
  rawYaml?: string | null;
}

export interface RuntimesConfigUpdate {
  enabled?: AgentRuntime[];
  apiKeys?: Partial<Record<AgentRuntime, string | null>>;
  limits?: {
    concurrency?: number;
    timeoutMinutes?: number;
    maxBudgetUsd?: number | null;
  };
}

export interface PipelineConfigUpdate {
  enabled?: boolean;
  id?: string;
  description?: string;
  maxRunsPerCase?: number;
  maxUsdPerDay?: number | null;
  rules?: PipelineRuleConfig[];
  rawYaml?: string | null;
}

export interface RoleConfigUpdate {
  description?: string;
  tools?: string[];
  allow?: string[];
  workspace?: boolean;
  runtime?: AgentRuntime;
  model?: string | null;
  instructions?: string;
  rawMarkdown?: string;
}

export interface MailTestRequest {
  target: 'smtp' | 'imap';
  host?: string;
  port?: number | null;
  secure?: boolean | null;
  user?: string;
  password?: string | null;
  mailbox?: string;
}

export interface GithubTestRequest {
  token?: string | null;
  repos?: string[];
  apiUrl?: string;
}

export interface N8nTestRequest {
  baseUrl?: string;
}

/** One file changed in a pull request, with its unified diff patch when available. */
export interface PullRequestFile {
  filename: string;
  status: 'added' | 'modified' | 'removed' | 'renamed' | 'copied' | 'changed';
  additions: number;
  deletions: number;
  changes: number;
  patch: string | null;
  previousFilename?: string | null;
}

/** One commit included in a pull request. */
export interface PullRequestCommit {
  sha: string;
  message: string;
  author: string;
  date: string | null;
  url: string | null;
}

/** A CI check run or commit status reported for the pull request head commit. */
export interface PullRequestCheck {
  id: string;
  name: string;
  status: 'queued' | 'in_progress' | 'completed';
  conclusion: 'success' | 'failure' | 'neutral' | 'cancelled' | 'skipped' | 'timed_out' | 'action_required' | 'pending' | null;
  summary: string | null;
  url: string | null;
}

export type PullRequestChecksOverall = 'passing' | 'failing' | 'pending' | 'none';

/** Complete in-console view of a tracked pull request: diff, commits, CI checks, and review history. */
export interface PullRequestInspection {
  /** Absent when the repository has no installation-level merge requirements. */
  protection?: { blocker: string | null };
  planScope?: { revision: number; outside: string[] };
  pullRequest: PullRequestWithEvents;
  live: boolean;
  title: string | null;
  body: string | null;
  draft: boolean;
  mergeable: boolean | null;
  headSha: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  files: PullRequestFile[];
  commits: PullRequestCommit[];
  checks: PullRequestCheck[];
  checksOverall: PullRequestChecksOverall;
  error: string | null;
}

export type PullRequestReviewVerdict = 'comment' | 'approve' | 'changes_requested';

/** One streamed output chunk from a running or recently finished agent process. */
export interface RunOutputChunk {
  seq: number;
  stream: 'stdout' | 'stderr' | 'status';
  text: string;
  at: string;
}

export interface CockpitRunSummary {
  id: string;
  caseId: string;
  caseNumber: number;
  caseTitle: string;
  agentId: string;
  runtime: AgentRuntime | null;
  model: string | null;
  status: string;
  costUsd: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

/** Operational command-center overview returned by `GET /api/cockpit`. */
export interface CockpitOverview {
  queuedActionsCount: number;
  queuedT3Count: number;
  openIncidentsCount: number;
  pausedAgents: { id: string; reason: string | null }[];
  activeRuns: CockpitRunSummary[];
  recentRuns: CockpitRunSummary[];
  recentExternalRuns: {
    id: string;
    caseId: string;
    caseNumber: number;
    caseTitle: string;
    reporterId: string;
    reportedAgent: string | null;
    stage: string | null;
    status: 'succeeded' | 'failed' | 'cancelled';
    lastConfirmedAt: string;
  }[];
  spendTodayUsd: number;
  dailyBudgetUsd: number | null;
  metrics: {
    decidedLast30Days: number;
    firstPassApprovalRate: number | null;
    mergedPrsLast30Days: number;
    avgCycleTimeMinutes: number | null;
    avgCostPerMergedPrUsd: number | null;
  };
}

export type ModelCatalogSource = 'api' | 'cli' | 'preset';

/** One selectable model entry for an AI runtime. */
export interface DiscoveredModel {
  id: string;
  label: string;
  source: ModelCatalogSource;
  alias?: boolean;
  description?: string | null;
}

/** Live or fallback catalog of available models for one AI runtime. */
export interface RuntimeModelCatalog {
  runtime: AgentRuntime;
  source: ModelCatalogSource;
  models: DiscoveredModel[];
  fetchedAt: string;
  error: string | null;
}

/** An action type offered by a built-in or configured connector, for policy capability & rule editing. */
export interface PolicyActionTypeInfo {
  type: string;
  description: string;
  readOnly: boolean;
  isUndo: boolean;
  connectorId: string;
  targetFields: string[];
  targetSchema: SchemaObject;
  reversible?: boolean;
}

/** Read-only policy rating. A target alone can never authorize execution. */
export interface PermissionCheck {
  evaluation: {
    tier: RiskTier;
    decision: 'allow' | 'queue' | 'deny';
    reason: string;
    rule: string;
    limitedBy: 'capability' | 'budget' | null;
    policyVersion: string;
  };
  scope: string;
  limits: { match: string; used: number; max: number; per: 'hour' | 'day'; onExceed: 'deny' | 'queue' }[];
  missing: string[];
  holds: string[];
  payloadScan: boolean;
  simulated: boolean;
  shadow: boolean;
  connectorId: string;
}

/** Policy catalog and tenant governance mode returned by `GET /api/policy/catalog`. */
export interface PolicyCatalogView {
  actionTypes: PolicyActionTypeInfo[];
  managedRoleIds: string[];
  activeAdminCount: number;
  directActivationAllowed: boolean;
  directActivationForced: boolean;
}

export interface PolicyShadowedRule {
  index: number;
  rule: string;
  by: string;
}

export interface PolicyValidationWarning {
  kind: 'ungranted_role';
  agentId: string;
  message: string;
}

/** Outcome of validating a candidate policy YAML via `POST /api/policy/validate`. */
export interface PolicyValidationResult {
  valid: boolean;
  error: string | null;
  version: string | null;
  shadowedRules: PolicyShadowedRule[];
  warnings: PolicyValidationWarning[];
}

/** Result of restoring a historical policy version via `POST /api/policy/versions/:seq/rollback`. */
export type PolicyRollbackResult =
  | { mode: 'activated'; version: PolicyVersionWithSource }
  | { mode: 'proposed'; action: Action };
