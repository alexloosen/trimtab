import { defaultCatalog, DockerStagingConnector, N8nConnector, type ConnectorCatalog, type GithubApi } from '@trimtab/connectors';
import { TicketService } from './ticket-service.ts';
import {
  ConflictError, DEFAULT_TENANT_ID, isMergeType, isWorkerAction, mergeCommit, normalizeRepoPaths, NotFoundError,
  PermissionError, WORKFLOW_WRITE, type Action, type PlanReviewGate, type RiskTier,
} from '@trimtab/core';
import { checkWorkerTarget, getCasePipeline, listAgents, withTransaction, type Pool } from '@trimtab/db';
import { isGranted } from '@trimtab/policy';
import { ActionService } from './action-service.ts';
import { ProjectAccess, type ProjectRules } from './project-access.ts';
import { WorkflowService } from './workflow-service.ts';
import { WorkflowStepService } from './workflow-step-service.ts';
import { AgentRunService, DEFAULT_RUNNER_OPTIONS, type RunnerOptions } from './agent-run-service.ts';
import { AgentService } from './agent-service.ts';
import { MemoryAnchorSink, type AnchorSink } from './anchor-sinks.ts';
import { AuditService, DEFAULT_ANCHORING_OPTIONS, type AnchoringOptions } from './audit-service.ts';
import { ApprovalMailService, type ApprovalMailOptions } from './approval-mail-service.ts';
import { AuthService, type AuthOptions } from './auth-service.ts';
import { BreakerService, DEFAULT_BREAKER_OPTIONS, type BreakerOptions } from './breaker-service.ts';
import { CallbackService, DEFAULT_CALLBACK_OPTIONS, type CallbackOptions } from './callback-service.ts';
import { CaseService } from './case-service.ts';
import { ChatApprovalService, DEFAULT_CHAT_APPROVAL_OPTIONS, type ChatApprovalOptions } from './chat-approval-service.ts';
import { ConfigService, type ConfigServiceOptions } from './config-service.ts';
import { ContextPackService } from './context-pack-service.ts';
import { DeliveryService, type ReleaseFeed } from './delivery-service.ts';
import { DEFAULT_EXECUTION_OPTIONS, ExecutionService, type ExecutionOptions } from './execution-service.ts';
import { FirstAdminService } from './first-admin-service.ts';
import { MessageService } from './message-service.ts';
import { DEFAULT_PIPELINE_OPTIONS, PipelineService, type PipelineOptions } from './pipeline-service.ts';
import {
  assertPlanReviewCompleteForApproval,
  automatedPlanReviewEnabled,
  computePlanReviewGate,
  planReviewGateById,
} from './plan-review-gate.ts';
import { IncidentService } from './incident-service.ts';
import { PolicyChangeService } from './policy-change-service.ts';
import { PolicyConnector } from './policy-connector.ts';
import { WorkerCommandConnector, WorkerCommandService } from './worker-command-service.ts';
import { PolicyService } from './policy-service.ts';
import type { PolicySource } from './policy-source.ts';
import { PullRequestService } from './pull-request-service.ts';
import { ReportService } from './report-service.ts';
import { RoleImprovementService } from './role-improvement-service.ts';
import { DEFAULT_SETTINGS_OPTIONS, SettingsService, type SettingsOptions } from './settings-service.ts';
import { SetupService, type SetupArea } from './setup-service.ts';
import { SwitchService } from './switch-service.ts';
import { DEFAULT_TRUST_RAMP_OPTIONS, TrustRampService, type TrustRampOptions } from './trust-ramp-service.ts';
import { UndoService } from './undo-service.ts';
import { UserService } from './user-service.ts';
import { VerificationService } from './verification-service.ts';
import type { Mailer } from '../mail/mailer.ts';
import { isolationIssues } from '../runner/container-sandbox.ts';

export * from './action-service.ts';
export * from './anchor-sinks.ts';
export * from './approval-mail-service.ts';
export * from './agent-service.ts';
export * from './agent-run-service.ts';
export * from './audit-service.ts';
export * from './auth-service.ts';
export * from './breaker-service.ts';
export * from './callback-service.ts';
export * from './case-service.ts';
export * from './chat-approval-service.ts';
export * from './config-service.ts';
export * from './context-pack-service.ts';
export * from './execution-service.ts';
export * from './first-admin-service.ts';
export * from './message-service.ts';
export * from './pipeline-service.ts';
export * from './pipeline-events.ts';
export * from './plan-review-gate.ts';
export * from './incident-service.ts';
export * from './policy-change-service.ts';
export * from './policy-connector.ts';
export * from './policy-service.ts';
export * from './policy-source.ts';
export * from './pull-request-service.ts';
export * from './report-service.ts';
export * from './role-improvement-service.ts';
export * from './switch-service.ts';
export * from './trust-ramp-service.ts';
export * from './undo-service.ts';
export * from './run-scope.ts';
export * from './settings-service.ts';
export * from './setup-service.ts';
export * from './user-service.ts';
export * from './verification-service.ts';

/** Everything the adapters (REST routes, CLI, MCP) need, for one tenant (ADR 0022). */
export interface Services {
  tenantId: string;
  agents: AgentService;
  runs: AgentRunService;
  pipeline: PipelineService;
  switches: SwitchService;
  incidents: IncidentService;
  breakers: BreakerService;
  undo: UndoService;
  users: UserService;
  auth: AuthService;
  projects: ProjectAccess;
  /** Creating the first admin of a fresh installation (ADR 0030). */
  firstAdmin: FirstAdminService;
  cases: CaseService;
  tickets: TicketService;
  workerCommands: WorkerCommandService;
  workflows: WorkflowService;
  workflowSteps: WorkflowStepService;
  messages: MessageService;
  pullRequests: PullRequestService;
  actions: ActionService;
  /** The policy that rates actions now. */
  policy: PolicySource;
  /** The policy's versions: history and activation. */
  policyVersions: PolicyService;
  /** Proposing policy changes, which a second person approves (ADR 0019). */
  policyChanges: PolicyChangeService;
  /** Track records, and proposing to trust what people keep approving unchanged (ADR 0020). */
  trustRamp: TrustRampService;
  /** Calling back workflows that wait for their actions (ADR 0024). */
  callbacks: CallbackService;
  /** Evidence for auditors (ADR 0025). */
  reports: ReportService;
  approvals: ApprovalMailService;
  /** Interactive Slack & Microsoft Teams T2 approval cards and signed callbacks (Phase 9.2). */
  chatApprovals: ChatApprovalService;
  readiness: () => Promise<{ ready: boolean; issues: string[]; metrics: Awaited<ReturnType<ExecutionService['metrics']>> }>;
  delivery: DeliveryService;
  execution: ExecutionService;
  audit: AuditService;
  /** What the tenant is connected to and how it is set up, for people to see. */
  setup: SetupService;
  /** Configuration set in the console (ADR 0031). */
  settings: SettingsService;
  /** Structured configuration view, updates, and dry-run connection checks for the console. */
  config: ConfigService;
  /** Structured verification artifacts (checks, diff stats, screenshots, preview URLs) per case. */
  verifications: VerificationService;
  /** Versioned shared project context packs injected automatically into managed agent runs. */
  contextPacks: ContextPackService;
  /** Role improvement proposals derived from recurring human amendments and rejections (Phase 9.1). */
  roleImprovements: RoleImprovementService;
  /** Computed automated plan-review status for a `plan.propose` action. */
  planReviewGate: (actionId: string) => Promise<PlanReviewGate>;
}

export interface ServiceOptions {
  /** The tenant these services work for; `pool` must be that tenant's (ADR 0021). Default: the default tenant. */
  tenantId: string;
  auth: AuthOptions;
  projectRules?: ProjectRules;
  releaseFeed?: ReleaseFeed;
  /** The connectors that carry out actions; everything simulated by default. */
  catalog: ConnectorCatalog;
  execution: ExecutionOptions;
  /** Where audit anchors are kept. In memory by default, which keeps nothing across restarts. */
  anchors: AnchorSink;
  anchoring: AnchoringOptions;
  /** Starting agents on cases; off without a launcher. */
  runner: RunnerOptions;
  /** Starting runs when things happen on cases; off without a pipeline. */
  pipeline: PipelineOptions;
  /** Circuit breakers watching the audit log; their rules are the policy's. */
  breakers: BreakerOptions;
  trustRamp: TrustRampOptions;
  callbacks: CallbackOptions;
  /** Notifying approvers by mail and reading their replies; off without a mailer. */
  notifications: { mailer: Mailer | null } & ApprovalMailOptions;
  /** Optional Slack & Microsoft Teams approval webhooks and signing secrets (Phase 9.2). */
  chat: Partial<ChatApprovalOptions>;
  /** How the tenant's configuration set it up, area by area; nothing by default. */
  setup: readonly SetupArea[];
  /** Configuration set in the console; nothing can be checked against startup by default. */
  settings: Omit<SettingsOptions, 'tenantId'>;
  /** Active tenant config & installation info for ConfigService. */
  config: Omit<ConfigServiceOptions, 'tenantId' | 'pipeline'>;
  /** Optional GitHub REST client for live PR inspection (diffs, checks) and in-console reviews. */
  githubApi: GithubApi | null;
  /** Override for allowing direct admin policy activation even with multiple active admins. */
  policyDirectActivate: boolean;
  /** Observe-only Shadow Mode settings (overrides config.shadowMode in tests). */
  shadowMode: { enabled: boolean; match: string[] };
}

export const DEFAULT_NOTIFICATION_OPTIONS: ServiceOptions['notifications'] = {
  mailer: null,
  publicUrl: 'http://127.0.0.1:4100',
  codeTtlHours: 72,
  onError: (error) => console.error('Notification error:', error),
};

export const DEFAULT_AUTH_OPTIONS: AuthOptions = { sessionHours: 12 };

/** `policy` is where every service reads the policy: in production the one stored in the database (StoredPolicy). */
export function createServices(pool: Pool, policy: PolicySource, options: Partial<ServiceOptions> = {}): Services {
  const projects = new ProjectAccess(pool, options.projectRules);
  const consoleOnly = Boolean(options.auth?.gateway || projects.restricted);
  const directActivate = options.policyDirectActivate ?? options.config?.config?.policyDirectActivate ?? false;
  const configuredShadow = projects.restricted ? undefined : options.shadowMode ?? options.config?.config?.shadowMode;
  const shadowMode = configuredShadow ?? { enabled: false, match: [] };
  const policyVersions = new PolicyService(pool, { directActivate, shadowMode, independent: consoleOnly });
  const audit = new AuditService(pool, options.anchors ?? new MemoryAnchorSink(), options.anchoring ?? DEFAULT_ANCHORING_OPTIONS);
  const callbacks = new CallbackService(pool, options.callbacks ?? DEFAULT_CALLBACK_OPTIONS);
  // Policy changes are carried out by Trimtab itself, whatever the other connectors are.
  const tenantId = options.tenantId ?? DEFAULT_TENANT_ID;
  const feed = options.releaseFeed;
  const staging = feed?.docker ? new DockerStagingConnector(tenantId, feed.repo, feed.docker) : undefined;
  const catalog = (options.catalog ?? defaultCatalog()).with(
    new PolicyConnector(policyVersions), new WorkerCommandConnector(pool), ...(staging ? [staging] : []));
  const requiredRealActions = options.config?.config?.requiredRealActions ?? [];
  const delivery = new DeliveryService(pool, feed, staging);
  const pipelineOptions = {
    separateRelease: Boolean(options.releaseFeed),
    ...(options.pipeline ?? DEFAULT_PIPELINE_OPTIONS),
    allowSimulated: !requiredRealActions.length && !catalog.connectors().some(({ connector }) =>
      !['policy', 'worker-commands'].includes(connector.id) && connector.describe().real),
    checkRuleGrant: async (agentId: string, rule: string, event: string) => {
      if (agentId !== 'reviewer') return null;
      const current = await policy.current();
      if ((event === 'pr.opened' || event === 'pr.updated') && !isGranted(current, agentId, 'pr.review')) {
        return 'Cannot complete automated review: the active policy does not grant pr.review to reviewer. Grant pr.review under Policy.';
      }
      if (event === 'action.queued' && rule === 'review-proposed-plan' && !isGranted(current, agentId, 'plan.review')) {
        return 'Cannot complete automated plan review: the active policy does not grant plan.review to reviewer. Grant plan.review under Policy.';
      }
      return null;
    },
  };
  const automatedReviewEnabled = () =>
    Boolean(pipelineOptions.pipeline?.rules.some((rule) => rule.run === 'reviewer' && (rule.on === 'pr.opened' || rule.on === 'pr.updated')));
  const runs = new AgentRunService(pool, options.runner ?? DEFAULT_RUNNER_OPTIONS, async () => (await policy.current()).costBudgets, tenantId, projects);
  const wakeReactive = () => {
    pipeline.kick();
    callbacks.kick();
  };
  const planReviewPolicy = {
    automatedPlanReviewEnabled: (tier: RiskTier | null) => automatedPlanReviewEnabled(pipelineOptions.pipeline, tier),
    hasActiveReviewer: (caseId: string) => runs.hasActiveRun(caseId, 'reviewer'),
  };
  const pullRequests = new PullRequestService(pool, options.githubApi ?? null, {
    protectedMerges: options.config?.config?.protectedMerges,
    automatedReviewEnabled,
    hasActiveReviewer: (caseId) => runs.hasActiveRun(caseId, 'reviewer'),
    canTrimtabRevise: (pull) => pipeline.canHandleRevision(pull.caseId, pull),
    onEvent: wakeReactive,
    reviewerDiagnostics: async (caseId) => {
      const [caseRuns, casePipe, currentPolicy] = await Promise.all([
        runs.ofCase(caseId),
        getCasePipeline(pool, caseId).catch(() => null),
        policy.current(),
      ]);
      const latestRun = caseRuns.find((run) => run.agentId === 'reviewer') ?? null;
      const reviewerTriggers = casePipe?.triggers.filter((trigger) => trigger.agentId === 'reviewer' && !trigger.proposeType) ?? [];
      const pendingTrigger = reviewerTriggers.some((trigger) => trigger.status === 'pending');
      const latestSkippedTrigger = reviewerTriggers.findLast((trigger) => trigger.status === 'skipped') ?? null;
      const missingGrant = isGranted(currentPolicy, 'reviewer', 'pr.review')
        ? null
        : 'Cannot complete automated review: the active policy does not grant pr.review to reviewer. Grant pr.review under Policy.';
      return {
        pendingTrigger,
        missingGrant,
        latestRun: latestRun
          ? {
              status: latestRun.status,
              createdAt: latestRun.createdAt,
              finishedAt: latestRun.finishedAt,
              result: latestRun.result,
              error: latestRun.error,
            }
          : null,
        latestSkippedTrigger: latestSkippedTrigger
          ? { createdAt: latestSkippedTrigger.createdAt, reason: latestSkippedTrigger.reason }
          : null,
      };
    },
    proposeMerge: async (pull, by, method) => {
      const currentPolicy = await policy.current();
      const registered = (await listAgents(pool)).filter((agent) => agent.status === 'active');
      const eligible = registered.filter(
        (agent) =>
          isGranted(currentPolicy, agent.id, 'pr.merge') &&
          (!projects.restricted || projects.agentRepository(agent.id) === pull.repo),
      );
      const chosen = eligible.find((agent) => agent.id === 'release') ?? eligible[0];
      if (!chosen) {
        throw new PermissionError('No active agent is granted pr.merge in the active policy.');
      }
      return actions.proposePullMerge({
        caseId: pull.caseId,
        agentId: chosen.id,
        requestedBy: by,
        target: { repo: pull.repo, pr: pull.number, base: pull.base, headSha: pull.headSha! },
        payload: method ? { method } : {},
        reason: `Merge pull request #${pull.number} into ${pull.base} (queued for approval from console).`,
      });
    },
  });
  const { mailer, ...notificationOptions } = options.notifications ?? DEFAULT_NOTIFICATION_OPTIONS;
  const canMail = !!mailer && !consoleOnly;
  const checkTarget = async (action: Action) => {
    await delivery.assertAllowed(action);
    if (isWorkerAction(action.type)) {
      await withTransaction(pool, client => checkWorkerTarget(client, action.caseId, action.type, action.target, false));
    }
  };
  const execution = new ExecutionService(pool, catalog, options.execution ?? DEFAULT_EXECUTION_OPTIONS, {
    resolveTickets: () => tickets.followUp(),
    checkDelivery: action => delivery.assertAllowed(action),
    retryNotices: async () => {
      if (consoleOnly) return;
      await Promise.all([approvals.deliver('approval_mail'), approvals.deliver('pull_request_mail'), chatApprovals.deliver()]);
    },
    requiredRealActions,
    beforeMerge: action => pullRequests.assertMergeAllowed(action),
    pullRequestTracked: canMail && !automatedReviewEnabled() ? action => void approvals.notifyPullRequest(action) : undefined,
    pullRequestReviewed: (_action, pullRequest) => {
      // If a pr.merge was already queued while review was pending, release its notification now that review passed.
      if (pullRequest.reviewStatus !== 'approved') return;
      void actions
        .list({ caseId: pullRequest.caseId, status: 'queued' })
        .then((queued) => {
          for (const candidate of queued) {
            if (isMergeType(candidate.type) && candidate.target.repo === pullRequest.repo && candidate.target.pr === pullRequest.number &&
                mergeCommit(candidate) === pullRequest.headSha) {
              void approvals.notifyQueued(candidate);
              void chatApprovals.notifyQueued(candidate);
            }
          }
        })
        .catch(notificationOptions.onError);
    },
    planReviewed: (reviewAction) => {
      // Release held human notifications for the queued plan now that automated plan review finished.
      const planActionId = typeof reviewAction.target.planActionId === 'string' ? reviewAction.target.planActionId : null;
      if (!planActionId) return;
      void actions
        .get(planActionId)
        .then((plan) => {
          if (plan.type === 'plan.propose' && plan.status === 'queued' && plan.revision === reviewAction.target.planRevision && plan.caseId === reviewAction.caseId) {
            void approvals.notifyQueued(plan);
            void chatApprovals.notifyQueued(plan);
          }
        })
        .catch(notificationOptions.onError);
    },
    onSettled: wakeReactive,
  });
  // Actions and approvals depend on each other (notifications and replies), as do actions and
  // breakers (a held proposal trips one, a trip pauses the agent); the callbacks run later.
  const actions: ActionService = new ActionService(pool, policy, catalog, {
    notices: () => ({ mail: canMail, chat: chatApprovals.recipients() }),
    prepareRunProposal: command => runs.prepareProposal(command),
    projects,
    consoleOnly,
    checkDelivery: action => delivery.assertAllowed(action),
    // The executor only acts if its loop was started (see buildApp's runBackgroundJobs).
    approved: () => execution.kick(),
    queued: (action) => {
      void approvals.notifyQueued(action);
      void chatApprovals.notifyQueued(action);
    },
    decisionHold: async (action) => {
      try {
        await checkTarget(action);
      } catch (error) {
        if (error instanceof ConflictError || error instanceof NotFoundError) return { kind: 'stale', reason: error.message };
        throw error;
      }
      if (isMergeType(action.type)) return pullRequests.decisionHold(action);
      if (action.type === 'plan.propose') {
        const gate = await computePlanReviewGate(pool, action, planReviewPolicy);
        if (gate.blocked) return { kind: 'review', reason: gate.reason ?? 'Waiting for automated plan review.' };
      }
      if (action.type === WORKFLOW_WRITE && typeof action.payload.expiresAt === 'string' && Date.parse(action.payload.expiresAt) <= Date.now()) {
        return { kind: 'expired', reason: 'Write expired. Request a fresh proposal.' };
      }
      return null;
    },
    mergeBlocker: async command => (await pullRequests.decisionHold(command))?.reason ?? null,
    beforeApprove: async (action) => {
      await checkTarget(action);
      if (isMergeType(action.type)) await pullRequests.assertMergeAllowed(action);
      if (action.type === 'plan.propose') {
        await assertPlanReviewCompleteForApproval(pool, action, planReviewPolicy);
      }
    },
    resolveEvidence: async (command) => {
      if (command.type === 'plan.propose') {
        const rawPaths = Array.isArray(command.payload.plannedPaths)
          ? command.payload.plannedPaths.filter((item): item is string => typeof item === 'string')
          : [];
        const touchedPaths = normalizeRepoPaths(rawPaths);
        return touchedPaths.length > 0 ? { touchedPaths } : undefined;
      }
      if (command.type !== 'pr.merge' && command.type !== 'pr.open' && command.type !== 'git.push') return undefined;
      let headSha: string | null = typeof command.payload.commit === 'string' ? command.payload.commit : null;
      let reviewerApproved: boolean | undefined;
      let prPaths: string[] = [];
      if (command.type === 'pr.merge' && typeof command.target.repo === 'string' && typeof command.target.pr === 'number') {
        const prFacts = await pullRequests.reviewFactsFor(command.target.repo, command.target.pr);
        headSha = prFacts.headSha ?? headSha;
        reviewerApproved = prFacts.reviewerApproved;
        prPaths = prFacts.touchedPaths;
      }
      const verified = await verifications.latestFactsForCase(command.caseId, headSha);
      const touchedPaths = prPaths.length > 0 ? prPaths : verified.touchedPaths;
      return {
        ...(touchedPaths.length > 0 ? { touchedPaths } : {}),
        ...(verified.checksPassed !== undefined ? { checksPassed: verified.checksPassed } : {}),
        ...(reviewerApproved !== undefined ? { reviewerApproved } : {}),
      };
    },
    repeatTripped: (breaker, action) => breakers.repeatTripped(breaker, action),
    decided: (action) => trustRamp.decided(action),
    onStateChanged: wakeReactive,
    acceptsCallback: (url) => callbacks.accepts(url),
    shadowMode,
  });
  const approvals = new ApprovalMailService(pool, actions, consoleOnly ? null : mailer, notificationOptions);
  const configChat = !consoleOnly && options.config?.config?.chat;
  const chatApprovals = new ChatApprovalService(pool, actions, {
    ...DEFAULT_CHAT_APPROVAL_OPTIONS,
    publicUrl: notificationOptions.publicUrl,
    onError: notificationOptions.onError,
    ...(configChat ? { slack: configChat.slack, teams: configChat.teams } : {}),
    ...(consoleOnly ? {} : options.chat),
  });
  const switches = new SwitchService(pool, runs);
  const agents = new AgentService(pool, tenantId);
  const cases = new CaseService(pool, options.callbacks?.sender?.origin, options.releaseFeed?.repo, projects, runs, execution, actions);
  const ticketConnector = catalog.connectors().map(entry => entry.connector)
    .find((connector): connector is N8nConnector => connector instanceof N8nConnector && connector.ticketClosure);
  const tickets: TicketService = new TicketService(pool, agents, actions, projects, ticketConnector);
  const verifications = new VerificationService(pool, projects.restricted);
  const contextPacks = new ContextPackService(pool);
  const policyChanges = new PolicyChangeService(actions, agents, cases, policyVersions);
  const trustRamp: TrustRampService = new TrustRampService(pool, policy, policyVersions, policyChanges, actions, options.trustRamp ?? DEFAULT_TRUST_RAMP_OPTIONS);
  const auth = new AuthService(pool, { ...(options.auth ?? DEFAULT_AUTH_OPTIONS), tenantId });
  const breakers = new BreakerService(pool, policy, switches, options.breakers ?? DEFAULT_BREAKER_OPTIONS);
  const setup = new SetupService(catalog, actions, policy, options.setup ?? []);
  const settings = new SettingsService(pool, { ...(options.settings ?? DEFAULT_SETTINGS_OPTIONS), tenantId });
  const roleImprovements = new RoleImprovementService(pool, settings);
  const config = new ConfigService(setup, settings, runs, {
    tenantId,
    config: options.config?.config ?? null,
    pipeline: pipelineOptions.pipeline,
    publicUrl: options.config?.publicUrl ?? notificationOptions.publicUrl,
    anchorMinutes: options.config?.anchorMinutes ?? Math.round((options.anchoring?.intervalMs ?? DEFAULT_ANCHORING_OPTIONS.intervalMs) / 60_000),
    env: options.config?.env,
  });
  const pipeline = new PipelineService(pool, runs, switches, pipelineOptions, actions);
  return {
    tenantId,
    projects,
    agents,
    runs,
    pipeline,
    switches,
    incidents: new IncidentService(pool, switches, policyChanges),
    breakers,
    undo: new UndoService(pool, actions, agents),
    users: new UserService(pool, consoleOnly),
    auth,
    firstAdmin: new FirstAdminService(pool, auth),
    cases,
    tickets,
    workerCommands: new WorkerCommandService(pool, agents, actions, projects),
    workflows: new WorkflowService(pool, cases, actions, options.callbacks?.sender ?? null),
    workflowSteps: new WorkflowStepService(pool, cases, setup, actions, options.config?.config?.n8nDiscovery ?? null),
    messages: new MessageService(pool, wakeReactive),
    pullRequests,
    actions,
    policy,
    policyVersions,
    policyChanges,
    trustRamp,
    callbacks,
    reports: new ReportService(pool, tenantId, policy, audit),
    approvals,
    chatApprovals,
    delivery,
    readiness: async () => {
      const [metrics, status] = await Promise.all([execution.metrics(), audit.status()]);
      const issues: string[] = [];
      if (metrics.queueSeconds > 300) issues.push('Approved action waiting longer than five minutes');
      if (metrics.failedNotices || metrics.failedArtifacts) issues.push('Follow-up failures');
      if (metrics.staleRuns) issues.push('Stale jobs');
      if (metrics.uncertain) issues.push('Check provider outcomes for interrupted or uncertain actions');
      if (status.state !== 'current') issues.push('Audit verification ' + status.state);
      const chain = status.chain;
      if (chain?.ok && chain.lastSeq && (!chain.latestAnchor || (chain.lastSeq > chain.latestAnchor.seq &&
          Date.now() - Date.parse(chain.latestAnchor.anchoredAt) > 2 * (options.anchoring ?? DEFAULT_ANCHORING_OPTIONS).intervalMs))) {
        issues.push('Audit anchor missing or overdue');
      }
      if (execution.heldTypes().length) issues.push('Required connectors unavailable');
      if (options.runner?.sandbox?.required) {
        issues.push(...await isolationIssues(options.runner.sandbox));
        if (!runs.enabled) issues.push('No enabled runtime supports the configured isolated model proxy');
      }
      return { ready: issues.length === 0, issues, metrics };
    },
    execution,
    audit,
    setup,
    settings,
    config,
    verifications,
    contextPacks,
    roleImprovements,
    planReviewGate: (actionId) => planReviewGateById(pool, actionId, planReviewPolicy),
  };
}
