import type { JsonObject } from './canonical-json.ts';
import type { ExternalRun, ExternalRunDetails } from './external-runs.ts';
import type { Postmortem } from './postmortem.ts';

export * from './line-diff.ts';
export * from './track-record.ts';
export * from './postmortem.ts';
export * from './report.ts';
export * from './fields.ts';
export * from './commits.ts';
export * from './contracts.ts';
export * from './role-improvements.ts';
export * from './guardrails.ts';
export * from './external-runs.ts';
export * from './case-history.ts';
export * from './workflows.ts';
export * from './workflow-steps.ts';

/** T0 read · T1 internal and reversible · T2 visible outside or hard to undo · T3 critical. See docs/concepts.md. */
export const RISK_TIERS = ['T0', 'T1', 'T2', 'T3'] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

export const ACTOR_TYPES = ['agent', 'human', 'system'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export interface Actor {
  type: ActorType;
  id: string;
}

export const AGENT_STATUSES = ['active', 'paused'] as const;
export type AgentStatus = (typeof AGENT_STATUSES)[number];

/** A registered agent. Its token is never part of this type; only whether it has one. */
export interface Agent {
  id: string;
  description: string;
  /**
   * A paused agent's tokens are refused, its runs are stopped and its approved actions wait
   * (ADR 0014).
   */
  status: AgentStatus;
  /** Why it was paused; null while it is active. */
  pausedReason: string | null;
  hasToken: boolean;
  tokenCreatedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const SWITCH_NAMES = ['halt', 'pipeline'] as const;
/** `halt` stops everything; `pipeline` stops the pipeline from starting runs (ADR 0014). */
export type SwitchName = (typeof SWITCH_NAMES)[number];

/** An engaged kill switch: who engaged it, when and why. */
export interface EngagedSwitch {
  by: Actor;
  at: string;
  reason: string;
}

/** The global kill switches; null where a switch is not engaged. */
export type Switches = Record<SwitchName, EngagedSwitch | null>;

export const INCIDENT_STATUSES = ['open', 'contained', 'resolved', 'reviewed'] as const;
/**
 * `open`: something is wrong; `contained`: the damage is stopped; `resolved`: dealt with, with a note why;
 * `reviewed`: its postmortem is written.
 */
export type IncidentStatus = (typeof INCIDENT_STATUSES)[number];

/** The kill switch an incident flipped (ADR 0014), so resolving it can release that switch. */
export type IncidentSwitch = { kind: 'agent'; agentId: string } | { kind: 'pipeline' } | { kind: 'halt' };

/** Something went wrong (ADR 0015): opened by a person or a circuit breaker, followed until resolved. */
export interface Incident {
  id: string;
  number: number;
  title: string;
  summary: string;
  status: IncidentStatus;
  /** Who noticed: a person, a breaker rule of the policy, or an exhausted budget (ADR 0016). */
  trigger: { kind: 'person' } | { kind: 'breaker' | 'budget'; rule: string };
  agentId: string | null;
  switch: IncidentSwitch | null;
  openedBy: Actor;
  createdAt: string;
  containedAt: string | null;
  resolved: { by: Actor; at: string; resolution: string } | null;
}

/** `INC-7`. */
export function incidentReference(number: number): string {
  return `INC-${number}`;
}

/** A case, action or agent run an incident is about, with a line that says what it is. */
export interface IncidentLink {
  type: 'case' | 'action' | 'run';
  id: string;
  /** The case it belongs to (for a case: itself), to link to its page. */
  caseId: string;
  label: string;
}

export interface IncidentNote {
  id: string;
  author: Actor;
  text: string;
  createdAt: string;
}

export interface IncidentDetail extends Incident {
  links: IncidentLink[];
  /** Oldest first. */
  notes: IncidentNote[];
  /** Written once it is resolved; then the incident is reviewed. */
  postmortem: Postmortem | null;
}

/** Ordered from least to most privileged: each role can do everything the ones before it can. */
export const ROLES = ['auditor', 'approver', 'admin'] as const;
export type Role = (typeof ROLES)[number];

export function hasRole(role: Role, required: Role): boolean {
  return ROLES.indexOf(role) >= ROLES.indexOf(required);
}

export const USER_STATUSES = ['active', 'disabled'] as const;
export type UserStatus = (typeof USER_STATUSES)[number];

export const DECISION_CHANNELS = ['console', 'email', 'slack', 'teams'] as const;
export type DecisionChannel = (typeof DECISION_CHANNELS)[number];
export const CHAT_CHANNELS = ['slack', 'teams'] as const;
export type ChatChannel = (typeof CHAT_CHANNELS)[number];

export interface ChatLinkState {
  channel: ChatChannel;
  enabled: boolean;
  linkedId: string | null;
  pending?: { id: string; expiresAt: string; externalUserId: string | null };
}

/** A human account. Credentials are never part of this type. */
export interface User {
  /** Effective grants returned only with the authenticated person's session. */
  projects?: { tenantWide: boolean; repositories: Record<string, Role> };
  id: string;
  displayName: string;
  role: Role;
  /** A disabled user cannot log in, and their sessions end. */
  status: UserStatus;
  /** Where notifications go; null if none is set. */
  email: string | null;
  /** Whether approvers are asked by email to decide queued actions (ADR 0011). */
  notifyByEmail: boolean;
  /** Verified Slack member ID (e.g. U01234567) for interactive T2 Slack approvals (Phase 9.2). */
  slackUserId: string | null;
  /** Verified Microsoft Teams user ID (AAD object ID / UPN) for interactive T2 Teams approvals (Phase 9.2). */
  teamsUserId: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export function actorOf(user: Pick<User, 'id'>): Actor {
  return { type: 'human', id: user.id };
}

export const CASE_STATUSES = ['open', 'closed'] as const;
export type CaseStatus = (typeof CASE_STATUSES)[number];

export const TRIAGE_REPLY = 'clickup.triage.reply';
export const TRIAGE_CLOSE = 'clickup.triage.close';
export const CLOSE_WEBHOOK = '/webhook/trimtab-clickup-close';

export interface TicketSnapshot {
  taskId: string;
  listId: string;
  requestRevision: number;
  version: string;
  status: string;
  terminal: boolean;
  closeStatus: string | null;
}

export interface TicketObservation extends TicketSnapshot {
  confirmedAt: string;
}

export interface UnconfirmedCallback {
  actionId: string;
  actionType: string;
  at: string;
}

/** One run through a pipeline, e.g. one customer request. Actions, artifacts and approvals hang off it. */
export interface Case {
  id: string;
  /** Immutable repository boundary in a project-restricted tenant. */
  repository?: string;
  /** Short, readable reference, used in mail subjects as `[TT-<number>]`. */
  number: number;
  title: string;
  source: string | null;
  /** What the case stands for in another system, unique within its repository or unbound work. */
  externalRef: string | null;
  /** Where people find that, e.g. the ticket's page. */
  url: string | null;
  status: CaseStatus;
  ticket?: TicketObservation;
  ticketIssue?: string;
  /** Latest workflow callback that failed delivery and has not been superseded by newer work. */
  unconfirmedCallback?: UnconfirmedCallback;
  resolution?: { actionId: string; reason: string; at: string };
  /** After reopening, earlier receipts cannot authorize work on this revision. */
  requestRevision?: number;
  createdAt: string;
}

/** `[TT-42]`: what mail subjects carry so a reply finds its case. */
export function caseReference(number: number): string {
  return `TT-${number}`;
}

export const MESSAGE_DIRECTIONS = ['in', 'out'] as const;
export type MessageDirection = (typeof MESSAGE_DIRECTIONS)[number];

/** One email of a case's conversation. */
export interface Message {
  id: string;
  caseId: string;
  direction: MessageDirection;
  /** RFC 5322 Message-ID without angle brackets. */
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  from: { address: string; name: string | null };
  to: string[];
  subject: string;
  text: string;
  sentAt: string;
}

export type PullRequestState = 'open' | 'merged' | 'closed';

/** A pull request a `pr.open` action created, tracked for its case (ADR 0013). */
export const PULL_REQUEST_REVIEW_STATUSES = ['pending_review', 'approved', 'changes_requested'] as const;
export type PullRequestReviewStatus = (typeof PULL_REQUEST_REVIEW_STATUSES)[number];

/** Whether human PR approval and `pr.merge` are currently gated by automated review. */
export interface PullRequestReviewGate {
  required: boolean;
  blocked: boolean;
  reviewerActive: boolean;
  /** True when the last automated review run or trigger ended without recording a verdict. */
  stalled?: boolean;
  /** True when only automated review requested changes and a human approver may override it by approving this commit. */
  overridable?: boolean;
  reason: string | null;
}

export interface PullRequest {
  /** A verified execution receipt may arrive before the watcher updates state. */
  mergeConfirmed?: boolean;
  /** A change request on this commit survives a later automated approval. */
  changesRequested?: boolean;
  id: string;
  caseId: string;
  /** `owner/name`. */
  repo: string;
  number: number;
  url: string;
  head: string;
  base: string;
  state: PullRequestState;
  /** Latest known commit SHA of the PR branch, used to tie automated review verdicts to the current code. */
  headSha: string | null;
  reviewStatus: PullRequestReviewStatus;
  reviewedHeadSha: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  reviewSummary: string | null;
  openedByActionId: string;
  createdAt: string;
  updatedAt: string;
}

export const PULL_REQUEST_EVENT_KINDS = ['comment', 'review', 'merged', 'closed'] as const;
export type PullRequestEventKind = (typeof PULL_REQUEST_EVENT_KINDS)[number];

/** Something that happened to a tracked pull request on GitHub, filed into its case. */
export interface PullRequestEvent {
  id: string;
  pullRequestId: string;
  kind: PullRequestEventKind;
  /** GitHub login or Trimtab agent id. */
  author: string;
  /** Comment or review text; empty for state changes. A review's text starts with its verdict. */
  body: string;
  url: string | null;
  occurredAt: string;
  /** Posted by Trimtab for an agent's `pr.comment` or `pr.review`. */
  fromTrimtab: boolean;
  /** A change request keeps its intent even when GitHub only accepted a comment. */
  verdict?: string | null;
  routedToWorkflow?: boolean;
  /** Set when a change request triggers immediate revision handling in Trimtab or an external workflow. */
  startedRevision?: 'trimtab' | 'workflow';
  /** Head commit SHA when the event was recorded, if known. */
  headSha?: string | null;
}

export interface PullRequestWithEvents extends PullRequest {
  /** Oldest first. */
  events: PullRequestEvent[];
  /** Computed review gate status when returned by the API. */
  reviewGate?: PullRequestReviewGate;
}

export const CASE_ARTIFACT_KINDS = ['ticket', 'repo', 'branch', 'pull_request', 'commit', 'review', 'link'] as const;
export type CaseArtifactKind = (typeof CASE_ARTIFACT_KINDS)[number];

export const VERIFICATION_KINDS = ['checks', 'diff', 'preview', 'screenshot'] as const;
export type VerificationKind = (typeof VERIFICATION_KINDS)[number];

export const VERIFICATION_STATUSES = ['passed', 'failed', 'info'] as const;
export type VerificationStatus = (typeof VERIFICATION_STATUSES)[number];

export interface VerificationCheckItem {
  name: string;
  status: 'passed' | 'failed' | 'skipped';
  command?: string | null;
  durationMs?: number | null;
  output?: string | null;
}

export interface VerificationDiffStats {
  filesChanged: number;
  additions: number;
  deletions: number;
}

export interface VerificationScreenshot {
  label: string;
  url?: string | null;
  dataUrl?: string | null;
}

/** Structured verification evidence recorded for a case/run (Phase 8.2). */
export interface VerificationArtifact {
  id: string;
  caseId: string;
  runId: string | null;
  recordedBy: Actor;
  kind: VerificationKind;
  status: VerificationStatus;
  summary: string;
  headSha: string | null;
  touchedPaths: string[];
  checks: VerificationCheckItem[];
  diffStats: VerificationDiffStats | null;
  previewUrl: string | null;
  screenshots: VerificationScreenshot[];
  createdAt: string;
}

/** One external or Git artifact tracked for a case (ticket/ClickUp link, repo, branch, PR, commit, review). */
export interface CaseArtifact {
  id: string;
  caseId: string;
  kind: CaseArtifactKind;
  label: string;
  url: string | null;
  meta: JsonObject;
  source: string;
  actionId: string | null;
  createdAt: string;
}

const GITHUB_BASE = 'https://github.com';

/** Web base URL for a GitHub repository (`owner/name`), defaulting to `https://github.com`. */
export function githubRepoUrl(repo: string, webBase = GITHUB_BASE): string {
  return `${webBase.replace(/\/$/, '')}/${repo}`;
}

export function githubBranchUrl(repo: string, branch: string, webBase = GITHUB_BASE): string {
  return `${githubRepoUrl(repo, webBase)}/tree/${encodeURIComponent(branch).replace(/%2F/g, '/')}`;
}

export function githubCompareUrl(repo: string, baseBranch: string, headBranch: string, webBase = GITHUB_BASE): string {
  const enc = (ref: string) => encodeURIComponent(ref).replace(/%2F/g, '/');
  return `${githubRepoUrl(repo, webBase)}/compare/${enc(baseBranch)}...${enc(headBranch)}`;
}

export function githubCommitUrl(repo: string, sha: string, webBase = GITHUB_BASE): string {
  return `${githubRepoUrl(repo, webBase)}/commit/${sha}`;
}

/** Human-readable provider + reference label for an external ticket URL (ClickUp, GitHub issue, Jira, etc.). */
export function externalLinkLabel(url: string | null, externalRef: string | null): { provider: string; label: string } {
  if (url) {
    const clickup = /clickup\.com\/t\/(?:[^/]+\/)?([A-Za-z0-9_-]+)/i.exec(url);
    if (clickup) return { provider: 'ClickUp', label: externalRef || `#${clickup[1]}` };
    const ghIssue = /github\.com\/([^/]+\/[^/]+)\/issues\/(\d+)/i.exec(url);
    if (ghIssue) return { provider: 'GitHub', label: externalRef || `${ghIssue[1]}#${ghIssue[2]}` };
    const jira = /\/browse\/([A-Z][A-Z0-9]+-\d+)/i.exec(url);
    if (jira) return { provider: 'Jira', label: externalRef || jira[1]! };
  }
  if (externalRef?.toLowerCase().startsWith('clickup:')) {
    return { provider: 'ClickUp', label: externalRef.slice('clickup:'.length) };
  }
  if (externalRef && /^[^/\s]+\/[^/\s]+#\d+$/.test(externalRef)) {
    return { provider: 'GitHub', label: externalRef };
  }
  return { provider: 'Ticket', label: externalRef || url || 'External link' };
}

export type ManagedRunSummary = Pick<AgentRun,
  'id' | 'agentId' | 'status' | 'createdAt' | 'startedAt' | 'finishedAt' | 'runnerState' | 'startedBy' | 'trigger' |
  'runtime' | 'model'> & {
  stage: string | null;
};

export type ExternalRunSummary = Pick<ExternalRun, 'id' | 'reporterId' | 'executionId' | 'executionUrl' | 'attempt' |
  'reportedAgent' | 'stage' | 'status' | 'startedAt' | 'lastConfirmedAt' | 'superseded' | 'claim' | 'origin' | 'control'> & {
  details?: Pick<ExternalRunDetails, 'workflowId' | 'runtime' | 'model'>;
};

export interface CaseDelivery {
  separate: boolean;
  merged?: Pick<PullRequest, 'repo' | 'number'>;
  events: DeliveryEvent[];
}

export interface CaseSummary extends Case {
  changesRequested?: boolean;
  decisionHolds?: DecisionHold[];
  ticketClose?: { status: ActionStatus; updatedAt: string; uncertain: boolean };
  attention?: {
    nextDecisionId: string | null;
    failedChecks: number;
    cost: { usd: number; measured: number; attempts: number; incomplete: boolean };
  };
  latestRun: ManagedRunSummary | null;
  /** Every open attempt and the last non-skipped outcome, newest confirmation first. */
  externalRuns: ExternalRunSummary[];
  delivery: CaseDelivery;
  failedCount: number;
  actionCount: number;
  queuedCount: number;
  lastActivityAt: string;
  /** Where the pipeline has taken the case: the stage of the last rule that started a run. */
  stage: string | null;
  pipelinePaused: boolean;
  /** External steps for which new claims are on hold. Existing runs may still be active. */
  heldSteps?: string[];
}

export const TRIGGER_STATUSES = ['pending', 'started', 'skipped'] as const;
export type TriggerStatus = (typeof TRIGGER_STATUSES)[number];

/** A pipeline rule that fired for an event on a case (ADR 0012), and what came of it. */
export interface PipelineTrigger {
  id: string;
  caseId: string;
  pipelineVersion: string;
  rule: string;
  stage: string;
  agentId: string;
  task: string;
  /** The event's name, e.g. `message.received`. */
  event: string;
  /** The audit entry the event comes from. */
  eventSeq: number;
  /** `pending` waits for the case's current run to end. */
  status: TriggerStatus;
  /** Why it was skipped. */
  reason: string | null;
  runId: string | null;
  /** Set for deterministic action-proposing rules (e.g. `pr.merge`), null for LLM run rules. */
  proposeType?: string | null;
  reviewedPull?: { repo: string; pr: number; base: string; headSha: string };
  /** The action proposed by a deterministic pipeline rule, if any. */
  actionId?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** A case as the pipeline sees it. */
export interface CasePipeline {
  stage: string | null;
  paused: { by: Actor; at: string } | null;
  /** Newest first. */
  triggers: PipelineTrigger[];
}

export const ACTION_STATUSES = [
  'proposed',
  'queued',
  'approved',
  'rejected',
  'executing',
  'executed',
  'failed',
  'compensated',
] as const;
export type ActionStatus = (typeof ACTION_STATUSES)[number];

export interface DecisionHold {
  kind: 'review' | 'changes_requested' | 'stale' | 'expired' | 'blocked';
  reason: string;
  /** True when an automated review hold is no longer making progress and needs intervention. */
  stalled?: boolean;
}

export function isMergeType(type: string) {
  return type === 'pr.merge' || type === 'github.pr.merge';
}

/** The workflow executor pins the source branch and commit, the GitHub connector pins base and commit. */
export function mergeCommit(action: Pick<Action, 'type' | 'target' | 'payload'>) {
  const sha = action.type === 'github.pr.merge' ? action.payload.commit : action.target.headSha;
  return typeof sha === 'string' && sha ? sha : null;
}

/** Anything an agent wants to do outside itself. Only the gateway turns an action into an effect. */
export interface Action {
  /** Current routing on case detail reads. Historical execution receipts remain separate. */
  configuredExecutor?: { id: string | null; mode: ExecutionMode };
  /** Parent case repository on work lists and detail reads. */
  repository?: string;
  /** Present only for two-person approval. Null until the first vote on this revision. */
  firstApprovalBy?: string | null;
  /** Included for queued plans and merges in decision lists. */
  waitingForReview?: boolean;
  decisionHold?: DecisionHold;
  /** Material version shown to the reviewer. Incremented on each amendment. */
  revision: number;
  id: string;
  caseId: string;
  agentId: string;
  /** Dotted name, e.g. `mail.send` or `git.push`. */
  type: string;
  target: JsonObject;
  payload: JsonObject;
  /** The agent's own explanation, shown to whoever approves it. */
  reason: string;
  /** How to undo the action, if it can be undone. */
  compensation: JsonObject | null;
  /** Set by the policy engine; null until evaluated. */
  riskTier: RiskTier | null;
  /** Why the policy put the action in this tier. */
  riskReason: string | null;
  status: ActionStatus;
  /** The policy version the decision was made under; null until evaluated. */
  policyVersion: string | null;
  /** Who approved or rejected it: the policy engine for automatic decisions, a human for queued ones. */
  decision: ActionDecision | null;
  /** Set once the executor has picked it up. */
  execution: ActionExecution | null;
  /** Set if a person changed the action before deciding it; `target`/`payload` are then the amended version. */
  amendment: ActionAmendment | null;
  /** The agent run that proposed it, if Trimtab started the agent (ADR 0010); null for agents run elsewhere. */
  runId: string | null;
  /** The person who asked for it, for actions Trimtab proposes on someone's behalf (undoing, ADR 0017). */
  requestedBy: Actor | null;
  createdAt: string;
  updatedAt: string;
}

export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'timed_out', 'cancelled', 'interrupted'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export type FinishedRunStatus = Exclude<RunStatus, 'queued' | 'running'>;

export function isRunActive(status: RunStatus): boolean {
  return status === 'queued' || status === 'running';
}

/** One time Trimtab started an agent on a case (ADR 0010). */
/** The agent programs Trimtab can start (ADR 0028), each with its maker's models. */
export const AGENT_RUNTIMES = ['claude-code', 'codex', 'gemini'] as const;
export type AgentRuntime = (typeof AGENT_RUNTIMES)[number];

export const SANDBOX_MODES = ['host', 'container'] as const;
export type SandboxMode = (typeof SANDBOX_MODES)[number];

export function isSandboxMode(value: string): value is SandboxMode {
  return (SANDBOX_MODES as readonly string[]).includes(value);
}

/** How people call them. */
export const RUNTIME_NAMES: Record<AgentRuntime, string> = {
  'claude-code': 'Claude Code (Anthropic)',
  codex: 'Codex CLI (OpenAI)',
  gemini: 'Gemini CLI (Google)',
};

export function isAgentRuntime(value: string): value is AgentRuntime {
  return (AGENT_RUNTIMES as readonly string[]).includes(value);
}

/**
 * How a runtime authenticates on this server (ADR 0032): an API key set in Trimtab, the login of the
 * account the server runs as (Claude Code, `codex login`), or a cloud's credentials (Vertex AI,
 * Bedrock), or an installation-managed isolated proxy. A runtime without any can't run.
 */
export const RUNTIME_ACCESS = ['api-key', 'login', 'cloud', 'gateway'] as const;
export type RuntimeAccess = (typeof RUNTIME_ACCESS)[number];

/** What each runtime's API key is called in Trimtab's settings, and who issues it. */
export const RUNTIME_API_KEYS: Record<AgentRuntime, { setting: string; issuer: string }> = {
  'claude-code': { setting: 'TRIMTAB_ANTHROPIC_API_KEY', issuer: 'Anthropic' },
  codex: { setting: 'TRIMTAB_OPENAI_API_KEY', issuer: 'OpenAI' },
  gemini: { setting: 'TRIMTAB_GEMINI_API_KEY', issuer: 'Google AI Studio' },
};

/** Model names and aliases as the runtimes take them, e.g. `opus`, `gpt-6.2-sol`, `flash`. */
const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9._:/@-]{0,99}$/;

export function isModelName(value: string): boolean {
  return MODEL_NAME.test(value);
}

/** A model people pick from a list rather than type. */
export interface ModelPreset {
  /** What the runtime is started with (`--model`). */
  id: string;
  label: string;
}

/**
 * The common models of each runtime, offered in the console (as of December 2026). Aliases follow
 * the maker's latest model and don't go stale; any other name the runtime knows is accepted too,
 * so a model released later needs no change here.
 */
export const MODEL_PRESETS: Record<AgentRuntime, readonly ModelPreset[]> = {
  'claude-code': [
    { id: 'opus', label: 'Claude Opus, latest' },
    { id: 'sonnet', label: 'Claude Sonnet, latest' },
    { id: 'haiku', label: 'Claude Haiku, latest (fast, low cost)' },
    { id: 'claude-fable-5-2', label: 'Claude Fable 5.2' },
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  ],
  codex: [
    { id: 'gpt-6.3-astra', label: 'GPT-6.3 Astra' },
    { id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol (everyday coding)' },
    { id: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
    { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra (small, fast)' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna (most efficient)' },
  ],
  gemini: [
    { id: 'auto', label: 'Auto (Gemini CLI picks per request)' },
    { id: 'pro', label: 'Gemini Pro, latest' },
    { id: 'flash', label: 'Gemini Flash, latest' },
    { id: 'flash-lite', label: 'Gemini Flash-Lite, latest (fast, low cost)' },
  ],
};

/** What a model costs, for runtimes that report tokens but no price (ADR 0028). */
export interface ModelPricing {
  inputUsdPerMTok: number;
  outputUsdPerMTok: number;
  /** Present on published rates. Manual overrides set a single rate for all input. */
  cachedInputUsdPerMTok?: number;
}

/** Published standard text rates, in USD per million tokens. See ADR 0028 for sources and limits. */
export interface PublishedModelPricing extends ModelPricing {
  cachedInputUsdPerMTok: number;
}

// https://developers.openai.com/api/docs/pricing and the individual model pages, checked 2026-12-13.
// Use exact IDs only. Neither a runtime default nor a moving alias identifies a particular price.
const CODEX_PRICES = new Map<string, PublishedModelPricing>([
  ['gpt-6.3-astra', { inputUsdPerMTok: 8, cachedInputUsdPerMTok: 0.4, outputUsdPerMTok: 40 }],
  ['gpt-6.2-sol', { inputUsdPerMTok: 2, cachedInputUsdPerMTok: 0.1, outputUsdPerMTok: 10 }],
  ['gpt-6.2-astra', { inputUsdPerMTok: 8, cachedInputUsdPerMTok: 0.4, outputUsdPerMTok: 40 }],
  ['gpt-6.1-sol', { inputUsdPerMTok: 2, cachedInputUsdPerMTok: 0.1, outputUsdPerMTok: 10 }],
  ['gpt-6.1-terra', { inputUsdPerMTok: 1, cachedInputUsdPerMTok: 0.05, outputUsdPerMTok: 5 }],
  ['gpt-6-astra', { inputUsdPerMTok: 10, cachedInputUsdPerMTok: 1, outputUsdPerMTok: 50 }],
  ['gpt-6-sol', { inputUsdPerMTok: 2, cachedInputUsdPerMTok: 0.2, outputUsdPerMTok: 10 }],
  ['gpt-6-luna', { inputUsdPerMTok: 0.1, cachedInputUsdPerMTok: 0.01, outputUsdPerMTok: 0.5 }],
  ['gpt-5.6-sol', { inputUsdPerMTok: 5, cachedInputUsdPerMTok: 0.5, outputUsdPerMTok: 30 }],
  ['gpt-5.6-terra', { inputUsdPerMTok: 2, cachedInputUsdPerMTok: 0.2, outputUsdPerMTok: 12 }],
  ['gpt-5-codex', { inputUsdPerMTok: 1.25, cachedInputUsdPerMTok: 0.125, outputUsdPerMTok: 10 }],
]);

export function publishedModelPricing(runtime: AgentRuntime, model: string | null): PublishedModelPricing | null {
  const price = runtime === 'codex' && model ? CODEX_PRICES.get(model) : null;
  return price ? { ...price } : null;
}

/**
 * Which runtime and model an agent works with (ADR 0028), as an admin set it in the console. An
 * agent without one runs as its role file says.
 */
export interface AgentAssignment {
  agentId: string;
  runtime: AgentRuntime;
  /** A model name or alias the runtime understands; null for the runtime's default. */
  model: string | null;
  pricing: ModelPricing | null;
  assignedBy: Actor;
  assignedAt: string;
}

/** Reference to a specific immutable project context pack version injected into an agent run (Phase 8.4). */
export interface ContextPackRef {
  name: string;
  version: number;
  sha256: string;
  repo: string | null;
}

/** One version of a shared project context pack (e.g. AGENTS.md, coding rules). */
export interface ContextPack extends ContextPackRef {
  id: string;
  description: string;
  content: string;
  active: boolean;
  createdBy: Actor;
  createdAt: string;
}

export interface AgentRun {
  /** Presence of the local run controller at read time. This is not a heartbeat from the model. */
  runnerState?: 'tracking' | 'stopping' | 'unconfirmed';
  id: string;
  caseId: string;
  /** The agent, which is also its role: `agents/roles/<agentId>.md`. */
  agentId: string;
  /** What it ran on, fixed when the run was requested (ADR 0028); null for runs from before that was recorded. */
  runtime: AgentRuntime | null;
  /** The model asked for; null for the runtime's default. */
  model: string | null;
  /** What the run was asked to do, in addition to the role's instructions. */
  task: string;
  status: RunStatus;
  startedBy: Actor;
  /** For roles that write code: the repository and the branch of the run's worktree. */
  workspace: { repo: string; branch: string; pull?: { pr: number; base: string; headSha: string } } | null;
  /** Mandatory isolation survives a change in deployment settings while this job is queued. */
  isolated?: boolean;
  /** Whether the run executed directly on the host or inside an isolated Docker container (ADR 0036). */
  sandboxMode?: SandboxMode;
  /** Project context pack versions injected into this run (Phase 8.4). */
  contextVersions?: ContextPackRef[];
  /** The pipeline rule that started it (ADR 0012); null if a person started it. */
  trigger: { pipelineVersion: string; rule: string } | null;
  /** Claude Code's session, to resume the conversation. */
  sessionId: string | null;
  /** The agent's final answer. */
  result: string | null;
  error: string | null;
  /** Reported by the runtime, or worked out from tokens and the assignment's pricing (ADR 0028). */
  costUsd: number | null;
  turns: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface ActionAmendment {
  /** Who amended it last. */
  by: Actor;
  at: string;
  comment: string | null;
  /** What the agent originally proposed. */
  original: { target: JsonObject; payload: JsonObject };
}

/** T0 < T1 < T2 < T3. */
export function stricterTier(a: RiskTier, b: RiskTier): RiskTier {
  return RISK_TIERS.indexOf(a) >= RISK_TIERS.indexOf(b) ? a : b;
}

export type ExecutionMode = 'real' | 'internal' | 'simulated' | 'unavailable';

export interface ActionExecution {
  /** The action ID identifies the effect. Recovery keeps the attempt that contacted the provider. */
  attemptId: string;
  connectorId: string | null;
  reconciliation: 'required' | 'observed' | 'absent' | null;
  startedAt: string;
  finishedAt: string | null;
  /** More than 1 when an execution was interrupted and retried. */
  attempts: number;
  result: JsonObject | null;
  error: string | null;
}

/** One effect recorded by the simulated outbox connector. */
export interface OutboxEntry {
  actionId: string;
  caseId: string;
  connector: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  summary: string;
  recordedAt: string;
}

/** The actor recorded for execution steps. */
export const EXECUTOR: Actor = { type: 'system', id: 'executor' };

/**
 * Trimtab's own agent (ADR 0017): it proposes undo actions when a person asks for them, so they go
 * through the policy and the executor like any action. It has no token and runs nowhere.
 */
export const TRIMTAB_AGENT_ID = 'trimtab';

const UNDO_SUFFIX = '.undo';

/** `git.push` → `git.push.undo`: the action type that undoes another (ADR 0017). */
export function undoTypeOf(type: string): string {
  return type + UNDO_SUFFIX;
}

/** `git.push.undo` → `git.push`; null for a type that undoes nothing. */
export function undoneTypeOf(type: string): string | null {
  return type.endsWith(UNDO_SUFFIX) ? type.slice(0, -UNDO_SUFFIX.length) : null;
}

/** The actor recorded for what circuit breakers do (ADR 0015). */
export const BREAKER: Actor = { type: 'system', id: 'breaker' };

/** The actor recorded for what the pipeline engine does (ADR 0012). */
export const PIPELINE: Actor = { type: 'system', id: 'pipeline' };

/** The actor recorded for starting and finishing agent runs (ADR 0010). */
export const RUNNER: Actor = { type: 'system', id: 'runner' };

export interface ActionDecision {
  by: Actor;
  at: string;
  comment: string | null;
}

const ACTION_TYPE_PATTERN = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*)+$/;
export const ACTION_TYPE_PATTERN_SOURCE = ACTION_TYPE_PATTERN.source;

export function isActionType(value: string): boolean {
  return ACTION_TYPE_PATTERN.test(value);
}

/** Identifiers of agents and humans: lower case, digits, ".", "_" and "-". */
const ACTOR_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;
export const ACTOR_ID_PATTERN_SOURCE = ACTOR_ID_PATTERN.source;
export const AGENT_ID_PATTERN_SOURCE = ACTOR_ID_PATTERN_SOURCE;

export function isActorId(value: string): boolean {
  return ACTOR_ID_PATTERN.test(value);
}

export const isAgentId = isActorId;

/** The actor recorded for decisions the policy engine makes on its own. */
export const POLICY_ENGINE: Actor = { type: 'system', id: 'policy-engine' };

/**
 * The tenant every installation has (ADR 0021): a single-tenant installation is just this one, with
 * its data where it always was.
 */
export const DEFAULT_TENANT_ID = 'default';

/** An organization or team with its own agents, people, policy and audit log (ADR 0021). */
export interface Tenant {
  /** Lower case letters, digits and "_", starting with a letter; it names the tenant's schema. */
  id: string;
  name: string;
  createdAt: string;
}

const TENANT_ID_PATTERN = /^[a-z][a-z0-9_]{1,39}$/;

export function isTenantId(value: string): boolean {
  return TENANT_ID_PATTERN.test(value);
}

/** The actor recorded for proposals of the trust ramp (ADR 0020). */
export const TRUST_RAMP: Actor = { type: 'system', id: 'trust-ramp' };

/** The actor recorded for what the server does on its own at startup, such as activating the first policy. */
export const SERVER: Actor = { type: 'system', id: 'server' };

/** A version of the policy as it was activated (ADR 0018). The newest one is the active policy. */
export interface PolicyVersion {
  /** Activation order; the highest is active. */
  seq: number;
  policyId: string;
  /** `<id>@<hash>`, as recorded with every decision made under it. */
  version: string;
  reason: string;
  activatedBy: Actor;
  activatedAt: string;
  /** The approved policy.change that activated it (ADR 0019); null if the server or the CLI did. */
  change: { actionId: string; caseId: string; requestedBy: Actor | null; approvedBy: Actor | null } | null;
}

export interface PolicyVersionWithSource extends PolicyVersion {
  /** The YAML as it was activated. */
  source: string;
}

/** Per-(agent, actionType) breakdown for the Shadow Mode onboarding impact report (Phase 9.3). */
export interface ShadowReportBreakdown {
  agentId: string;
  actionType: string;
  wouldQueue: number;
  wouldDeny: number;
  wouldTrip: number;
}

/** One historical action that Shadow Mode let through while recording what the policy would have done. */
export interface ShadowReportEntry {
  seq: number;
  actionId: string;
  caseId: string | null;
  agentId: string;
  actionType: string;
  wouldHaveDecided: 'queue' | 'deny';
  wouldHaveTier: RiskTier;
  wouldHaveReason: string;
  wouldHaveRule: string | null;
  wouldHaveLimitedBy: string | null;
  wouldHaveTripped: string | null;
  at: string;
}

/** Onboarding impact report computed from shadowed `action.evaluated` audit entries (Phase 9.3). */
export interface ShadowReport {
  enabled: boolean;
  match: string[];
  totalEvaluated: number;
  totalShadowed: number;
  wouldQueue: number;
  wouldDeny: number;
  wouldTrip: number;
  byAgentAndType: ShadowReportBreakdown[];
  recent: ShadowReportEntry[];
}

export type SimulationChangeKind = 'unchanged' | 'stricter' | 'looser';

export interface PolicySimulationOutcome {
  tier: RiskTier;
  decision: 'allow' | 'queue' | 'deny';
  rule: string | null;
  reason: string;
  limitedBy: string | null;
}

export interface PolicySimulationItem {
  actionId: string;
  caseId: string;
  agentId: string;
  type: string;
  createdAt: string;
  current: PolicySimulationOutcome;
  candidate: PolicySimulationOutcome;
  change: SimulationChangeKind;
}

/** Result of replaying recent historical actions against a draft policy (Phase 9.3). */
export interface PolicySimulationResult {
  activeVersion: string;
  candidateVersion: string;
  replayedCount: number;
  incompleteCount: number;
  incomplete: { actionId: string; caseId: string; type: string; reason: string }[];
  unchangedCount: number;
  stricterCount: number;
  looserCount: number;
  newlyAllowed: number;
  newlyQueued: number;
  newlyDenied: number;
  changed: PolicySimulationItem[];
}

export const PLAN_GUIDELINE_STATUSES = ['pass', 'concern', 'na'] as const;
export type PlanGuidelineStatus = (typeof PLAN_GUIDELINE_STATUSES)[number];

/** One structured check of an implementation plan against an active project guideline / context pack. */
export interface PlanGuidelineCheck {
  guideline: string;
  status: PlanGuidelineStatus;
  note?: string;
}

/** Computed automated plan-review status for a queued `plan.propose` action. */
export interface PlanReviewGate {
  /** Whether automated plan review is required before human approval (pipeline rule or active reviewer run). */
  required: boolean;
  /** Whether human approval and notifications are currently blocked waiting for automated plan review. */
  blocked: boolean;
  /** Whether a reviewer agent run is currently queued or running on the case. */
  reviewerActive: boolean;
  verdict: 'approve' | 'changes_requested' | null;
  summary: string | null;
  findings: string[];
  reviewActionId: string | null;
  reason: string | null;
}

/**
 * Normalizes repository-relative file paths for path-aware policy evaluation and verification artifacts:
 * converts backslashes to `/`, strips leading `./` and `/`, trims whitespace, drops empties, and deduplicates.
 */
export function normalizeRepoPaths(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of paths) {
    const clean = raw.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '').replace(/^\/+/, '');
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
  }
  return result;
}

export const DELIVERY_STAGES = ['tested', 'deployed', 'verified', 'delivered', 'failed', 'rolled_back'] as const;
export type DeliveryStage = (typeof DELIVERY_STAGES)[number];
export const DOCKER_STAGING = 'docker-staging';

export interface DeliveryEvent {
  stage: DeliveryStage;
  repo: string;
  pr: number;
  commit: string;
  artifact: string;
  environment: string;
  restoredArtifact?: string;
  incidentId?: string;
  /** Bound by the server, never accepted as CI assertions. */
  provider?: typeof DOCKER_STAGING;
  deploymentId?: string;
  previousArtifact?: string;
  actionId?: string;
  approvedBy?: string;
  health?: 'healthy' | 'unhealthy';
}

export function acceptsDeliveryStage(previous: DeliveryStage | undefined, next: DeliveryStage): boolean {
  if (previous === undefined) return next === 'tested';
  if (previous === 'tested') return next === 'deployed';
  if (previous === 'deployed') return next === 'verified' || next === 'failed';
  if (previous === 'verified') return next === 'delivered' || next === 'failed';
  return previous === 'failed' && next === 'rolled_back';
}
