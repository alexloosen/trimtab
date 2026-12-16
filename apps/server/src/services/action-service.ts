import {
  canonicalize,
  evidenceHash,
  hasRole,
  isWorkerAction,
  isMergeType,
  TRIMTAB_AGENT_ID,
  TRIAGE_CLOSE,
  DEFAULT_GUARDRAIL_OUTBOUND_TYPES,
  PermissionError,
  redactSensitiveData,
  redactSensitiveText,
  scanPayloadForGuardrails,
  stricterTier,
  undoneTypeOf,
  ValidationError,
  WORKFLOW_WRITE,
  type Action,
  type Actor,
  type DecisionChannel,
  type DecisionHold,
  type JsonObject,
  type PermissionCheck,
  type RiskTier,
} from '@trimtab/core';
import type { ConnectorCatalog } from '@trimtab/connectors';
import {
  amendAction,
  assertWorkflowProposal,
  checkWorkerTarget,
  countRecentProposals,
  decideAction,
  getAgent,
  getSwitches,
  getAction,
  getRun,
  listActions,
  proposeAction,
  reconcileEffect,
  type NoticeTargets,
  type ActionEvaluation,
  type ActionQuery,
  type Pool,
  type ProposeActionInput,
} from '@trimtab/db';
import { DEFAULT_POLICY_GUARDRAILS, budgetUsage, evaluate, matchesActionType, missingRuleFacts, targetFits, type Policy, type ProposalEvidence } from '@trimtab/policy';
import type { PolicySource } from './policy-source.ts';
import type { ProjectAccess } from './project-access.ts';
import { requireSafeCallback, requireSafeFields } from './data-boundary.ts';

export interface ProposeActionCommand extends ProposeActionInput {
  reason: string;
  compensation?: JsonObject | null;
  proposalKey?: string;
}

export interface AmendActionCommand {
  /** The new target; unchanged if omitted. */
  target?: JsonObject;
  /** The new payload; unchanged if omitted. */
  payload?: JsonObject;
  by: Actor;
  comment?: string | null;
}

/**
 * What happens next is not the ActionService's business: these run after an action becomes
 * approved (the executor is kicked) or queued (approvers are notified). They must not throw.
 */
export interface ActionEvents {
  notices?: () => NoticeTargets;
  projects?: ProjectAccess;
  consoleOnly?: boolean;
  checkDelivery?: (action: ProposeActionCommand) => Promise<void>;
  prepareRunProposal?: (action: ProposeActionCommand) => Promise<void>;
  approved?: (action: Action) => void;
  queued?: (action: Action) => void;
  decisionHold?: (action: Action) => Promise<DecisionHold | null>;
  /** Optional guard run before a human approves a queued action (e.g. mandatory automated PR review gate). */
  beforeApprove?: (action: Action) => Promise<void>;
  mergeBlocker?: (command: ProposeActionCommand) => Promise<string | null>;
  /** Optional evidence resolver for evidence- and path-aware policy rules (Phase 8.3 & structured plans). */
  resolveEvidence?: (
    command: Pick<ProposeActionCommand, 'caseId' | 'type' | 'target' | 'payload' | 'agentId'>,
  ) => Promise<ProposalEvidence | undefined>;
  /** A repeat breaker held this proposal (ADR 0015); awaited, so the agent hears back once it is stopped. */
  repeatTripped?: (breaker: string, action: Action) => Promise<void>;
  /** A person decided it (the trust ramp looks at the track record, ADR 0020); awaited, never throws. */
  decided?: (action: Action) => Promise<void>;
  /** Fired whenever an action is queued, denied, amended, approved, or rejected so reactive loops wake immediately. */
  onStateChanged?: () => void;
  /** Whether a proposal may ask to be called back at this URL (ADR 0024); none may without it. */
  acceptsCallback?: (url: string) => boolean;
  /** Observe-only Shadow Mode settings (Phase 9.3). Never shadows policy.change or halt. */
  shadowMode?: { enabled: boolean; match: readonly string[] };
}

export interface DecideActionCommand {
  revision: number | undefined;
  approve: boolean;
  by: Actor;
  comment?: string | null;
  channel?: DecisionChannel;
  viaMessageId?: string;
  viaExternalUserId?: string;
}

/**
 * Use cases around actions. Every way an action can enter the system (REST, MCP, CLI, demo)
 * goes through propose(), so the catalog and the policy apply the same way everywhere.
 */
export class ActionService {
  readonly #pool: Pool;
  readonly #policy: PolicySource;
  readonly #catalog: ConnectorCatalog;
  readonly #events: ActionEvents;

  constructor(pool: Pool, policy: PolicySource, catalog: ConnectorCatalog, events: ActionEvents = {}) {
    this.#pool = pool;
    this.#policy = policy;
    this.#catalog = catalog;
    this.#events = events;
  }

  get catalog(): ConnectorCatalog {
    return this.#catalog;
  }

  /**
   * Whether Trimtab can put things back as they were after an action of this type, for the policy's
   * rule that T1 means reversible (ADRs 0017, 0027): a counter-action such as a retraction mail
   * doesn't count. Undo actions themselves aren't undone, so the question doesn't apply to them.
   */
  reversible(type: string): boolean | undefined {
    return undoneTypeOf(type) === null ? this.#catalog.restores(type) : undefined;
  }

  shadows(type: string): boolean {
    if (isWorkerAction(type) || type === TRIAGE_CLOSE) return false;
    const mode = this.#events.shadowMode;
    if (!mode?.enabled || type === 'policy.change' || type === 'policy.change.undo' || type === WORKFLOW_WRITE) return false;
    return mode.match.length === 0 || mode.match.some(pattern => matchesActionType(pattern, type));
  }

  /** A snapshot for a person, without resolving case evidence or entering the proposal transaction. */
  async checkPermission(input: { agentId: string; type: string; target: JsonObject }): Promise<PermissionCheck> {
    const { agentId, type, target } = input;
    this.#catalog.validateTarget(type, target);
    const [policy, agent, switches, usage] = await Promise.all([
      this.#policy.current(), getAgent(this.#pool, agentId), getSwitches(this.#pool), countRecentProposals(this.#pool, agentId),
    ]);
    const proposal = { ...input, reversible: this.reversible(type) };
    const evaluation = evaluate(policy, proposal, usage);
    const grants = policy.agents?.[agentId]?.may.filter(grant => matchesActionType(grant.match, type)) ?? [];
    const matching = grants.find(grant => targetFits(grant.target, target));
    const scope = !policy.agents ? 'All registered agents may propose.' : !matching ? evaluation.reason
      : [matching.match, ...Object.entries(matching.target).map(([field, value]) => `${field} matches ${value}`)].join(' · ');
    const limits = policy.budgets.filter(b => matchesActionType(b.match, type)).map(budget => ({
      ...budget, used: budgetUsage(budget, usage),
    }));

    const missing = missingRuleFacts(policy, proposal);
    for (const breaker of policy.breakers) {
      if (breaker.when === 'repeat' && matchesActionType(breaker.match, type)) {
        missing.push(`The repeat check needs the payload. ${breaker.count} identical proposals in ${breaker.minutes} minutes trigger ${breaker.name}.`);
      }
    }
    if (isMergeType(type)) missing.push('Review and merge requirements must be checked on the actual pull request.');
    const holds: string[] = [];
    if (agent.status === 'paused') holds.push(`Agent paused. ${agent.pausedReason ?? ''}`);
    if (switches.halt) holds.push(`Global halt. ${switches.halt.reason}`);
    if (switches.pipeline) holds.push(`New pipeline runs paused. ${switches.pipeline.reason}`);
    return {
      evaluation, scope, limits, missing, holds,
      simulated: this.#catalog.simulated(type),
      connectorId: this.#catalog.connectorFor(type).id,
      payloadScan: this.#shouldScanGuardrails(policy, type),
      shadow: this.shadows(type) && !switches.halt,
    };
  }

  /** How the active policy rates a type for an agent, without proposing anything. */
  async rating(type: string, agentId: string): Promise<{ tier: RiskTier; decision: string }> {
    return evaluate(await this.#policy.current(), { type, agentId, reversible: this.reversible(type) });
  }

  /**
   * Checks the proposal against the catalog (ValidationError if no connector handles it in this
   * shape), then records it with the policy's decision: rule, the agent's capabilities and budgets.
   *
   * Budgets are counted inside the proposal's transaction, under the agent's lock, so proposals
   * arriving at the same moment can't exceed one together (ADR 0016).
   */
  async propose(command: ProposeActionCommand): Promise<Action> {
    if (command.type === TRIAGE_CLOSE) throw new PermissionError('Use the confirmed triage reply to request closure.');
    if (isWorkerAction(command.type)) throw new PermissionError('Use the command on the claimed worker attempt.');
    if (command.type === WORKFLOW_WRITE) throw new PermissionError('Use the verified workflow and its claimed input.');
    return this.#propose(command);
  }

  proposeWorkerCommand(command: ProposeActionCommand) {
    if (!isWorkerAction(command.type) || command.agentId !== TRIMTAB_AGENT_ID || command.requestedBy?.type !== 'human') {
      throw new PermissionError('A person must request this command from the case.');
    }
    return this.#propose(command);
  }

  proposeTicketClose(caseId: string, target: JsonObject, requestedBy: Actor) {
    return this.#propose({
      caseId, type: TRIAGE_CLOSE, agentId: TRIMTAB_AGENT_ID, requestedBy, target, payload: {},
      reason: 'Already implemented · Instructions posted. Close the linked ticket as ' + String(target.closeStatus) + '.',
    });
  }

  proposePullMerge(command: {
    caseId: string;
    agentId: string;
    target: { repo: string; pr: number; base: string; headSha: string };
    payload: JsonObject;
    reason: string;
    requestedBy: Actor;
  }) {
    return this.#propose({ ...command, type: 'pr.merge' });
  }

  proposeWorkflow(command: ProposeActionCommand, connectionId: string, threshold: number) {
    if (command.type !== WORKFLOW_WRITE || !command.externalRunId) throw new ValidationError('A guided step claim is required.');
    return this.#propose(command, { connectionId, threshold });
  }

  async #propose(command: ProposeActionCommand, workflow?: { connectionId: string; threshold: number }): Promise<Action> {
    this.#catalog.validate(command);
    if (command.proposalKey && (!command.externalRunId || command.runId || command.requestedBy)) {
      throw new ValidationError('A proposal key requires a registered worker and its external run ID.');
    }
    if (command.callbackUrl) requireSafeCallback(command.callbackUrl);
    const requiresTwo = await this.#events.projects?.checkProposal(command);
    await this.#events.checkDelivery?.(command);
    // Trimtab calls only its tenant's own n8n back, never an address a proposal names (ADR 0024).
    if (command.callbackUrl && !this.#events.acceptsCallback?.(command.callbackUrl)) {
      throw new ValidationError('callbackUrl must be a resume URL of this tenant’s n8n instance');
    }
    if (command.runId) await this.#events.prepareRunProposal?.(command);
    const evidence = this.#events.resolveEvidence ? await this.#events.resolveEvidence(command) : undefined;
    const proposal = { ...command, reversible: this.reversible(command.type), ...(evidence ? { evidence } : {}) };
    const deployment = command.type === 'deployment.promote' || command.type === 'deployment.rollback';
    const blocker = requiresTwo ? 'Two people must approve this project action'
      : workflow && Number(command.payload.amount) > workflow.threshold
      ? `Amount exceeds the workflow approval threshold of ${workflow.threshold}.`
      : deployment ? 'Staging changes require human authorization'
      : isMergeType(command.type) ? (await this.#events.mergeBlocker?.(command) ?? (command.requestedBy?.type === 'human' ? 'Pull request merges require explicit human approval.' : null)) : null;
    const shadow = !blocker && this.shadows(command.type);

    const retry = command.proposalKey ? {
      keyHash: evidenceHash({ key: command.proposalKey }),
      inputHash: evidenceHash({ type: command.type, target: command.target, payload: command.payload,
        reason: command.reason, compensation: command.compensation ?? null, callbackUrl: command.callbackUrl ?? null }),
    } : undefined;
    const { action, tripped, replayed } = await proposeAction(this.#pool, { ...command, retry }, async (client) => {
      if (workflow && command.externalRunId) await assertWorkflowProposal(client, workflow.connectionId, command.externalRunId);
      if (isWorkerAction(command.type)) await checkWorkerTarget(client, command.caseId, command.type, command.target, true);
      const policy = await this.#policy.forDecision(client);
      const filters = { customPatterns: policy.guardrails?.customPatterns };
      return {
        rationale: {
          reason: redactSensitiveText(command.reason, filters),
          compensation: command.compensation ? redactSensitiveData(command.compensation, filters) : null,
        },
        notices: this.#events.notices?.(),
        requiresTwo,
        evidence: replayEvidence(evidence, policy),
        rate: (usage) => {
          const rating = this.applyGuardrails(policy, command.type, command.target, command.payload, evaluate(policy, proposal, usage));
          if (!blocker || rating.decision !== 'allow') return rating;
          return { ...rating, decision: 'queue', limitedBy: 'guardrail', reason: blocker };
        },
        repeatBreakers: policy.breakers.flatMap((breaker) =>
          breaker.when === 'repeat' && matchesActionType(breaker.match, command.type) ? [breaker] : [],
        ),
        shadow,
      };
    });
    if (replayed) return action;
    if (action.status === 'approved') this.#events.approved?.(action);
    if (action.status === 'queued') {
      if (await this.readyForNotice(action)) this.#events.queued?.(action);
    }
    this.#events.onStateChanged?.();
    if (tripped) await this.#events.repeatTripped?.(tripped.name, action);
    return action;
  }

  /**
   * A person changes a queued action before deciding it (ADR 0011). The amended version must fit the
   * catalog, and the policy rates it again: if it would refuse it (e.g. a target outside the agent's
   * capabilities), the amendment is refused; otherwise the stricter of old and new tier applies.
   * The action stays queued.
   */
  async amend(id: string, command: AmendActionCommand): Promise<Action> {
    const projects = this.#events.projects;
    if (projects?.restricted) await projects.authorize(await projects.human(command.by), 'approver', 'action', id);
    const action = await getAction(this.#pool, id);
    if (action.type === WORKFLOW_WRITE) throw new ValidationError('Reject this write and submit a corrected source revision.');
    if (action.type === TRIAGE_CLOSE) throw new ValidationError('Reject this closure and recheck the ticket.');
    if (isMergeType(action.type)) throw new ValidationError('Request changes and review a fresh proposal for the revised commit.');
    if (isWorkerAction(action.type)) throw new ValidationError('Reject this command and review the current attempt.');
    if (action.type === 'deployment.promote' || action.type === 'deployment.rollback') {
      throw new ValidationError('Reject this staging change and request a new proposal.');
    }
    if (action.runId && ['git.push', 'pr.open', 'pr.review'].includes(action.type) && (await getRun(this.#pool, action.runId)).isolated) {
      throw new ValidationError('Reject this request and have an isolated run propose the corrected revision.');
    }
    if (action.requestedBy) {
      throw new ValidationError(`Trimtab proposed this ${action.type} for ${action.requestedBy.id}; reject it and ask for another instead of changing it`);
    }
    const target = command.target ?? action.target;
    const payload = command.payload ?? action.payload;
    await projects?.checkProposal({ ...action, target, payload });
    if (canonicalize(target) === canonicalize(action.target) && canonicalize(payload) === canonicalize(action.payload)) {
      throw new ValidationError('The amendment changes nothing');
    }
    this.#catalog.validate({ type: action.type, target, payload });
    const comment = redactSensitiveText(command.comment?.trim() ?? '') || null;
    const evidence = this.#events.resolveEvidence
      ? await this.#events.resolveEvidence({
          caseId: action.caseId,
          type: action.type,
          target,
          payload,
          agentId: action.agentId,
        })
      : undefined;
    const amended = await amendAction(this.#pool, id, {
      notices: this.#events.notices?.(),
      target,
      payload,
      by: command.by,
      comment,
      rate: async (client, before) => {
        const policy = await this.#policy.forDecision(client);
        const baseEvaluation = evaluate(policy, {
          type: before.type,
          agentId: before.agentId,
          target,
          reversible: this.reversible(before.type),
          ...(evidence ? { evidence } : {}),
        });
        const evaluation = this.applyGuardrails(policy, before.type, target, payload, baseEvaluation);
        if (evaluation.decision === 'deny') {
          throw new PermissionError(`The policy would refuse the amended action: ${evaluation.reason}`);
        }
        return evaluation;
      },
    });
    if (await this.readyForNotice(amended)) {
      this.#events.queued?.(amended);
    }
    this.#events.onStateChanged?.();
    return amended;
  }

  /** A human approves or rejects a queued action. Throws ConflictError if it isn't queued or gated. */
  async decide(id: string, command: DecideActionCommand): Promise<Action> {
    const projects = this.#events.projects;
    if (this.#events.consoleOnly && command.channel && command.channel !== 'console') {
      throw new PermissionError('Decide in the console with a verified session');
    }
    if (projects?.restricted) await projects.authorize(await projects.human(command.by), 'approver', 'action', id);
    const existing = command.approve ? await getAction(this.#pool, id) : null;
    if (existing?.status === 'queued') await this.#events.beforeApprove?.(existing);
    const repo = existing?.repository ?? null;
    const comment = redactSensitiveText(command.comment?.trim() ?? '') || null;
    const requiresTwo = existing && projects ? projects.requiresTwo(repo, existing.type) : false;
    const action = await decideAction(this.#pool, id, {
      ...command, comment, requiresTwo,
      mayApprove: (userId, role) => projects?.mayApprove(repo, userId, role) === true,
    });
    if (action.status === 'queued') return action;
    if (action.status === 'approved') this.#events.approved?.(action);
    this.#events.onStateChanged?.();
    await this.#events.decided?.(action);
    return action;
  }

  async reconcile(id: string, input: { attemptId: string; outcome: 'observed' | 'absent'; note: string; by: Actor }) {
    const projects = this.#events.projects;
    if (!projects) throw new PermissionError('An administrator must verify the provider outcome');
    const human = await projects.human(input.by);
    if (human.kind !== 'human' || !hasRole(human.user.role, 'admin')) throw new PermissionError('Administrator required');
    await projects.authorize(human, 'admin', 'action', id);
    const note = input.note.trim();
    if (!note || note.length > 500) throw new ValidationError('Describe the provider evidence in 1 to 500 characters');
    requireSafeFields(note);
    return reconcileEffect(this.#pool, id, { ...input, note });
  }

  get(id: string): Promise<Action> {
    return getAction(this.#pool, id);
  }

  /** Use the same gate as approval notifications. Recheck at decision time. */
  async readyForNotice(action: Action): Promise<boolean> {
    return action.status === 'queued' && !await this.#events.decisionHold?.(action);
  }

  async queue(repositories?: readonly string[], caseId?: string): Promise<Action[]> {
    return this.withReviewStatus(await listActions(this.#pool, { status: 'queued', caseId, limit: null }, repositories));
  }

  async withReviewStatus(actions: Action[]): Promise<Action[]> {
    return Promise.all(actions.map(async action => {
      if (action.status !== 'queued') return action;
      const hold = await this.#events.decisionHold?.(action);
      if (hold) return { ...action, waitingForReview: hold.kind === 'review', decisionHold: hold };
      return isMergeType(action.type) || action.type === 'plan.propose' ? { ...action, waitingForReview: false } : action;
    }));
  }

  /** Oldest first. */
  list(query: ActionQuery = {}, repositories?: readonly string[]): Promise<Action[]> {
    return listActions(this.#pool, query, repositories);
  }

  #shouldScanGuardrails(policy: Policy, type: string): boolean {
    if (this.#events.projects?.restricted) return true;
    if (type === 'policy.change' || type === 'policy.change.undo') return false;
    const cfg = policy.guardrails ?? DEFAULT_POLICY_GUARDRAILS;
    if (cfg.secrets === 'off' && cfg.pii === 'off') return false;
    if (cfg.match.length > 0) return cfg.match.some((pattern) => matchesActionType(pattern, type));
    if (DEFAULT_GUARDRAIL_OUTBOUND_TYPES.includes(type)) return true;
    try {
      return this.#catalog.connectorFor(type).id === 'n8n';
    } catch {
      return false;
    }
  }

  applyGuardrails(
    policy: Policy,
    type: string,
    target: JsonObject,
    payload: JsonObject,
    evaluation: ActionEvaluation,
  ): ActionEvaluation {
    if (!this.#shouldScanGuardrails(policy, type)) return evaluation;
    const configured = policy.guardrails ?? DEFAULT_POLICY_GUARDRAILS;
    // Deployment restrictions cannot be relaxed by editing the tenant policy.
    const cfg = this.#events.projects?.restricted
      ? { ...configured, secrets: 'deny', pii: 'deny' } as const : configured;
    const findings = scanPayloadForGuardrails(
      { target, payload },
      {
        scanSecrets: cfg.secrets !== 'off',
        scanPii: cfg.pii !== 'off',
        customPatterns: cfg.customPatterns,
        skipPiiPaths: type === 'mail.send' || type === 'mail.draft' ? ['target.to'] : [],
      },
    );
    if (findings.length === 0) return evaluation;

    let strongest: 'deny' | 'escalate' | null = null;
    for (const finding of findings) {
      const action = finding.kind === 'secret' ? cfg.secrets : cfg.pii;
      if (action === 'deny') {
        strongest = 'deny';
        break;
      }
      if (action === 'escalate') strongest = 'escalate';
    }
    if (!strongest) return evaluation;

    const summary = findings
      .slice(0, 3)
      .map((f) => `${f.rule} in ${f.fieldPath} (${f.redacted})`)
      .join(', ');
    if (strongest === 'deny') {
      const options = { customPatterns: cfg.customPatterns };
      return {
        ...evaluation,
        tier: stricterTier(evaluation.tier, 'T3'),
        decision: 'deny',
        limitedBy: 'guardrail',
        reason: `Blocked by payload guardrail: ${summary}`,
        guardrailFindings: findings,
        redactedInput: { target: redactSensitiveData(target, options), payload: redactSensitiveData(payload, options) },
      };
    }

    return {
      ...evaluation,
      tier: 'T3',
      decision: evaluation.decision === 'deny' ? 'deny' : 'queue',
      limitedBy: 'guardrail',
      reason: `Escalated to T3 by payload guardrail: ${summary}`,
      guardrailFindings: findings,
    };
  }
}

/** Keep bounded repository paths and verification booleans. Partial path sets would make "only" unsafe. */
function replayEvidence(evidence: ProposalEvidence | undefined, policy: Policy): ProposalEvidence | undefined {
  if (!evidence) return undefined;
  const { checksPassed, reviewerApproved, touchedPaths } = evidence;
  const facts: ProposalEvidence = { checksPassed, reviewerApproved };
  if (touchedPaths && touchedPaths.length <= 100 && touchedPaths.every(path => path.length <= 500)) {
    const findings = scanPayloadForGuardrails({ target: {}, payload: { touchedPaths } }, {
      scanSecrets: true, scanPii: true, customPatterns: policy.guardrails?.customPatterns,
    });
    if (!findings.length) facts.touchedPaths = touchedPaths;
  }
  return facts;
}
