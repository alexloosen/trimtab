import type { Actor, AgentRuntime, RiskTier, RuntimeAccess } from './domain.ts';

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
  enabled: AgentRuntime[];
  providers: RuntimeProviderConfigView[];
  limits: {
    concurrency: number;
    timeoutMinutes: number;
    maxBudgetUsd: number | null;
  };
}

export interface PipelineRuleConfig {
  name: string;
  stage: string;
  on: string;
  when?: Record<string, string | boolean | readonly (string | boolean)[]>;
  run: string;
  task: string;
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
