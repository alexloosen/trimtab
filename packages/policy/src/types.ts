import type { CustomGuardrailPattern, GuardrailAction, RiskTier } from '@trimtab/core';

/** Ordered from least to most restrictive; combining checks always keeps the stricter one. */
export const DECISIONS = ['allow', 'queue', 'deny'] as const;
export type Decision = (typeof DECISIONS)[number];

/** File path glob constraints for path-aware policy rules (Phase 8.3). */
export interface PathCondition {
  /** Matches when at least one touched file matches any of these globs (e.g. `packages/db/migrations/**`). */
  any?: string[];
  /** Matches when touched files are present and every touched file matches at least one of these globs (e.g. `docs/**`). */
  only?: string[];
  /** Matches when touched files are present and none matches any of these globs. */
  none?: string[];
}

/** Verification fact constraints for evidence-gated policy rules (Phase 8.3). */
export interface EvidenceCondition {
  checksPassed?: boolean;
  reviewerApproved?: boolean;
}

export interface PolicyRule {
  /** Action type pattern: `*` matches one dotted segment, `**` any number of segments. */
  match: string;
  /** Only for this agent's proposals; any agent if omitted. */
  agent?: string;
  /** Target field → pattern its value must match (`*` matches any characters), as in capabilities. */
  target?: Record<string, string>;
  /** Optional touched file path constraints. */
  paths?: PathCondition;
  /** Optional verification / review evidence requirements. */
  evidence?: EvidenceCondition;
  tier: RiskTier;
  reason: string;
  /** Overrides the decision the tier would give. Use it to forbid an action type outright. */
  decision?: Decision;
}

/** Permission for an agent to propose actions of the matching types, optionally only for some targets. */
export interface Capability {
  /** Action type pattern, as in rules. */
  match: string;
  /** Target field → pattern the field's value must match (`*` matches any characters). Empty: any target. */
  target: Record<string, string>;
}

export interface AgentGrant {
  may: Capability[];
}

export const BUDGET_PERIODS = ['hour', 'day'] as const;
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

/** A rate limit per agent: at most `max` actions of the matching types per period. */
export interface Budget {
  match: string;
  max: number;
  per: BudgetPeriod;
  /** What happens to an action beyond the budget: a human looks at it, or it is refused. */
  onExceed: 'queue' | 'deny';
  reason: string;
}

export const COST_PERIODS = ['run', 'hour', 'day'] as const;
export type CostPeriod = (typeof COST_PERIODS)[number];

/**
 * A model cost limit per agent (ADR 0016): at most `usd` per run, or for all its runs per hour or
 * day. Written under `budgets:` with `usd` instead of `max`.
 */
export interface CostBudget {
  usd: number;
  per: CostPeriod;
  reason: string;
}

export const BREAKER_CONDITIONS = ['repeat', 'rejections', 'failures', 'cost'] as const;
export type BreakerCondition = (typeof BREAKER_CONDITIONS)[number];

/** What a tripped breaker stops (ADR 0014's kill switches). */
export const BREAKER_SCOPES = ['agent', 'pipeline', 'halt'] as const;
export type BreakerScope = (typeof BREAKER_SCOPES)[number];

interface BreakerBase {
  /** Unique in the policy; named in the incident and the audit log. */
  name: string;
  reason: string;
  pause: BreakerScope;
}

/**
 * A circuit breaker (ADR 0015): a pattern of an agent's behavior Trimtab treats as abnormal. When it
 * trips, the scope it names is stopped and an incident is opened.
 */
export type Breaker =
  /** The same action (type, target and payload) proposed `count` times within `minutes`. */
  | (BreakerBase & { when: 'repeat'; match: string; count: number; minutes: number })
  /** `count` of the agent's last `of` decided actions rejected, by people or the policy. */
  | (BreakerBase & { when: 'rejections'; match: string; count: number; of: number })
  /** The agent's last `count` executions failed. */
  | (BreakerBase & { when: 'failures'; match: string; count: number })
  /** The agent's runs cost more than `usd` within `minutes`. */
  | (BreakerBase & { when: 'cost'; usd: number; minutes: number });

/**
 * Which action types the trust ramp (ADR 0020) may propose letting through for an agent, once a
 * person approved `after` of its actions of that type in a row without changing them.
 */
export interface TrustRamp {
  /** Action type pattern, as in rules. */
  match: string;
  /** Clean approvals in a row before Trimtab proposes the change. */
  after: number;
  /** Why this kind of action may earn trust; added to the proposed rule's reason. */
  reason: string;
}

/** Deterministic payload guardrails for scanning outbound actions for leaked secrets & PII (Phase 9.4). */
export interface PolicyGuardrails {
  /** Action when a secret (API key, token, private key, JWT) is detected. Default: `deny`. */
  secrets: GuardrailAction;
  /** Action when PII (credit card, SSN, IBAN, or custom PII pattern) is detected. Default: `escalate` (to T3). */
  pii: GuardrailAction;
  /** Action type patterns to scan; empty uses Trimtab's default outbound types plus all n8n webhooks. */
  match: string[];
  /** Optional tenant-specific regex patterns. */
  customPatterns: CustomGuardrailPattern[];
}

export const DEFAULT_POLICY_GUARDRAILS: PolicyGuardrails = {
  secrets: 'deny',
  pii: 'escalate',
  match: [],
  customPatterns: [],
};

export interface Policy {
  id: string;
  /** `<id>@<first 12 hex chars of the source's SHA-256>`; changes whenever the file changes. */
  version: string;
  description: string;
  /** What happens to an action at each tier. */
  tiers: Record<RiskTier, Decision>;
  /** Applied when no rule matches. */
  fallback: { tier: RiskTier; reason: string };
  rules: PolicyRule[];
  /**
   * What each agent may propose. null: the policy grants no capabilities, so every registered agent
   * may propose every action type. Otherwise an agent that isn't listed may propose nothing.
   */
  agents: Record<string, AgentGrant> | null;
  /** Limits on the number of actions. */
  budgets: Budget[];
  /** Limits on the model cost of agent runs. */
  costBudgets: CostBudget[];
  breakers: Breaker[];
  trustRamp: TrustRamp[];
  /** Deterministic secret & PII payload guardrails (Phase 9.4); omitted uses DEFAULT_POLICY_GUARDRAILS. */
  guardrails?: PolicyGuardrails;
}

export type PolicyDraft = Omit<Policy, 'version'>;

/** Policy or draft before a content-addressed version hash is attached. */
export type PolicyLike = PolicyDraft & { version?: string };

/** An agent's recent proposals (rejected ones excluded), counted per action type and period. */
export type Usage = Record<BudgetPeriod, Record<string, number>>;

export interface Evaluation {
  tier: RiskTier;
  decision: Decision;
  reason: string;
  /** The rule's match pattern, or `fallback`. */
  rule: string;
  /** What made the decision stricter than the rule's, if anything. */
  limitedBy: 'capability' | 'budget' | null;
  policyVersion: string;
}

/** Verified facts attached to a proposal at evaluation time (Phase 8.3). */
export interface ProposalEvidence {
  touchedPaths?: string[];
  checksPassed?: boolean;
  reviewerApproved?: boolean;
}

export interface Proposal {
  type: string;
  /** Without an agent, capabilities and budgets aren't checked (e.g. to describe a type in general). */
  agentId?: string;
  target?: Record<string, unknown>;
  /**
   * Whether Trimtab can undo it (its connector has a compensation, ADR 0017). `false` keeps it out
   * of T1, which promises reversibility; unknown (undefined) changes nothing.
   */
  reversible?: boolean;
  /** Optional verification & touched-path facts for evidence- and path-aware rules. */
  evidence?: ProposalEvidence;
}

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyError';
  }
}
