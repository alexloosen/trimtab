import {
  canonicalize,
  DEFAULT_GUARDRAIL_OUTBOUND_TYPES,
  PermissionError,
  redactSecretsInPayload,
  scanPayloadForGuardrails,
  stricterTier,
  undoneTypeOf,
  ValidationError,
  type Action,
  type Actor,
  type DecisionChannel,
  type JsonObject,
  type RiskTier,
} from '@trimtab/core';
import type { ConnectorCatalog } from '@trimtab/connectors';
import {
  amendAction,
  decideAction,
  getAction,
  listActions,
  proposeAction,
  type ActionEvaluation,
  type ActionQuery,
  type Pool,
  type ProposeActionInput,
} from '@trimtab/db';
import { DEFAULT_POLICY_GUARDRAILS, evaluate, matchesActionType, type Policy, type ProposalEvidence } from '@trimtab/policy';
import type { PolicySource } from './policy-source.ts';

export type ProposeActionCommand = ProposeActionInput;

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
  approved?: (action: Action) => void;
  queued?: (action: Action) => void;
  /** Optional gate before notifying approvers of a queued action (e.g. hold `pr.merge` notice until automated review finishes). */
  shouldNotifyQueued?: (action: Action) => Promise<boolean>;
  /** Optional guard run before a human approves a queued action (e.g. mandatory automated PR review gate). */
  beforeApprove?: (action: Action) => Promise<void>;
  /** Optional evidence resolver for evidence- and path-aware policy rules (Phase 8.3 & structured plans). */
  resolveEvidence?: (
    command: Pick<ProposeActionCommand, 'caseId' | 'type' | 'target' | 'payload' | 'agentId'>,
  ) => Promise<ProposalEvidence | undefined>;
  /** A repeat breaker held this proposal (ADR 0015); awaited, so the agent hears back once it is stopped. */
  repeatTripped?: (breaker: string, action: Action) => Promise<void>;
  /** A person decided it (the trust ramp looks at the track record, ADR 0020); awaited, never throws. */
  decided?: (action: Action) => Promise<void>;
  /** Whether a proposal may ask to be called back at this URL (ADR 0024); none may without it. */
  acceptsCallback?: (url: string) => boolean;
  /** Observe-only Shadow Mode settings (Phase 9.3). Never shadows policy.change or halt. */
  shadowMode?: { enabled: boolean; match: readonly string[] };
}

export interface DecideActionCommand {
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
    this.#catalog.validate(command);
    // Trimtab calls only its tenant's own n8n back, never an address a proposal names (ADR 0024).
    if (command.callbackUrl && !this.#events.acceptsCallback?.(command.callbackUrl)) {
      throw new ValidationError('callbackUrl must be a resume URL of this tenant’s n8n instance');
    }
    const evidence = this.#events.resolveEvidence ? await this.#events.resolveEvidence(command) : undefined;
    const proposal = { ...command, reversible: this.reversible(command.type), ...(evidence ? { evidence } : {}) };
    const shadowMode = this.#events.shadowMode;
    const isGovernanceSelfChange = command.type === 'policy.change' || command.type === 'policy.change.undo';
    const shadow =
      Boolean(shadowMode?.enabled) &&
      !isGovernanceSelfChange &&
      (shadowMode!.match.length === 0 || shadowMode!.match.some((pattern) => matchesActionType(pattern, command.type)));

    const { action, tripped } = await proposeAction(this.#pool, command, async (client) => {
      const policy = await this.#policy.forDecision(client);
      return {
        rate: (usage) =>
          this.#applyGuardrails(policy, command.type, command.target, command.payload, evaluate(policy, proposal, usage)),
        repeatBreakers: policy.breakers.flatMap((breaker) =>
          breaker.when === 'repeat' && matchesActionType(breaker.match, command.type) ? [breaker] : [],
        ),
        shadow,
      };
    });
    if (action.status === 'approved') this.#events.approved?.(action);
    if (action.status === 'queued') {
      const notify = this.#events.shouldNotifyQueued ? await this.#events.shouldNotifyQueued(action) : true;
      if (notify) this.#events.queued?.(action);
    }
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
    const action = await getAction(this.#pool, id);
    if (action.requestedBy) {
      throw new ValidationError(`Trimtab proposed this ${action.type} for ${action.requestedBy.id}; reject it and ask for another instead of changing it`);
    }
    const target = command.target ?? action.target;
    const payload = command.payload ?? action.payload;
    if (canonicalize(target) === canonicalize(action.target) && canonicalize(payload) === canonicalize(action.payload)) {
      throw new ValidationError('The amendment changes nothing');
    }
    this.#catalog.validate({ type: action.type, target, payload });
    const comment = command.comment?.trim() || null;
    const evidence = this.#events.resolveEvidence
      ? await this.#events.resolveEvidence({
          caseId: action.caseId,
          type: action.type,
          target,
          payload,
          agentId: action.agentId,
        })
      : undefined;
    return amendAction(this.#pool, id, {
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
        const evaluation = this.#applyGuardrails(policy, before.type, target, payload, baseEvaluation);
        if (evaluation.decision === 'deny') {
          throw new PermissionError(`The policy would refuse the amended action: ${evaluation.reason}`);
        }
        return evaluation;
      },
    });
  }

  /** A human approves or rejects a queued action. Throws ConflictError if it isn't queued or gated. */
  async decide(id: string, command: DecideActionCommand): Promise<Action> {
    if (command.approve && this.#events.beforeApprove) {
      const existing = await getAction(this.#pool, id);
      if (existing.status === 'queued') await this.#events.beforeApprove(existing);
    }
    const comment = command.comment?.trim() || null;
    const action = await decideAction(this.#pool, id, { ...command, comment });
    if (action.status === 'approved') this.#events.approved?.(action);
    await this.#events.decided?.(action);
    return action;
  }

  get(id: string): Promise<Action> {
    return getAction(this.#pool, id);
  }

  /** Oldest first. */
  list(query: ActionQuery = {}): Promise<Action[]> {
    return listActions(this.#pool, query);
  }

  #shouldScanGuardrails(policy: Policy, type: string): boolean {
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

  #applyGuardrails(
    policy: Policy,
    type: string,
    target: JsonObject,
    payload: JsonObject,
    evaluation: ActionEvaluation,
  ): ActionEvaluation {
    if (!this.#shouldScanGuardrails(policy, type)) return evaluation;
    const cfg = policy.guardrails ?? DEFAULT_POLICY_GUARDRAILS;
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
    const hasSecret = findings.some((f) => f.kind === 'secret');

    if (strongest === 'deny') {
      return {
        ...evaluation,
        tier: stricterTier(evaluation.tier, 'T3'),
        decision: 'deny',
        limitedBy: 'guardrail',
        reason: `Blocked by payload guardrail: ${summary}`,
        guardrailFindings: findings,
        ...(hasSecret ? { redactedInput: redactSecretsInPayload({ target, payload }, cfg.customPatterns) } : {}),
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
