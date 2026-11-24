import { createHash } from 'node:crypto';
import { RISK_TIERS, type RiskTier } from '@trimtab/core';
import { parse } from 'yaml';

export const DECISIONS = ['allow', 'queue', 'deny'] as const;
export type Decision = (typeof DECISIONS)[number];

export interface PolicyRule {
  /** Action type pattern: `*` matches one dotted segment, `**` any number of segments. */
  match: string;
  tier: RiskTier;
  reason: string;
  /** Overrides the decision the tier would give. Use it to forbid an action type outright. */
  decision?: Decision;
}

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
}

export class PolicyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PolicyError';
  }
}

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const MATCH_PATTERN = /^(\*\*|\*|[a-z][a-z0-9_]*)(\.(\*\*|\*|[a-z][a-z0-9_]*))*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new PolicyError(`${path} must be a non-empty string`);
  return value;
}

function requireTier(value: unknown, path: string): RiskTier {
  if (!RISK_TIERS.includes(value as RiskTier)) throw new PolicyError(`${path} must be one of ${RISK_TIERS.join(', ')}`);
  return value as RiskTier;
}

function requireDecision(value: unknown, path: string): Decision {
  if (!DECISIONS.includes(value as Decision)) throw new PolicyError(`${path} must be one of ${DECISIONS.join(', ')}`);
  return value as Decision;
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new PolicyError(`${path}.${key} is not a known field`);
  }
}

/** Parses and validates a policy written in YAML. Throws PolicyError with the offending path. */
export function parsePolicy(source: string): Policy {
  let doc: unknown;
  try {
    doc = parse(source);
  } catch (error) {
    throw new PolicyError(`Invalid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(doc)) throw new PolicyError('A policy must be a YAML mapping');
  rejectUnknownKeys(doc, ['id', 'description', 'tiers', 'fallback', 'rules'], 'policy');

  const id = requireString(doc.id, 'policy.id');
  if (!ID_PATTERN.test(id)) throw new PolicyError('policy.id must be lower case letters, digits, ".", "_" or "-"');

  if (!isRecord(doc.tiers)) throw new PolicyError('policy.tiers must map every tier to a decision');
  rejectUnknownKeys(doc.tiers, RISK_TIERS, 'policy.tiers');
  const tiers = Object.fromEntries(
    RISK_TIERS.map((tier) => [tier, requireDecision((doc.tiers as Record<string, unknown>)[tier], `policy.tiers.${tier}`)]),
  ) as Record<RiskTier, Decision>;

  if (!isRecord(doc.fallback)) throw new PolicyError('policy.fallback must have a tier and a reason');
  rejectUnknownKeys(doc.fallback, ['tier', 'reason'], 'policy.fallback');
  const fallback = {
    tier: requireTier(doc.fallback.tier, 'policy.fallback.tier'),
    reason: requireString(doc.fallback.reason, 'policy.fallback.reason'),
  };

  const rawRules = doc.rules ?? [];
  if (!Array.isArray(rawRules)) throw new PolicyError('policy.rules must be a list');
  const rules = rawRules.map((raw: unknown, i): PolicyRule => {
    const path = `policy.rules[${i}]`;
    if (!isRecord(raw)) throw new PolicyError(`${path} must be a mapping`);
    rejectUnknownKeys(raw, ['match', 'tier', 'reason', 'decision'], path);
    const match = requireString(raw.match, `${path}.match`);
    if (!MATCH_PATTERN.test(match)) throw new PolicyError(`${path}.match "${match}" is not a valid action type pattern`);
    const rule: PolicyRule = {
      match,
      tier: requireTier(raw.tier, `${path}.tier`),
      reason: requireString(raw.reason, `${path}.reason`),
    };
    if (raw.decision !== undefined) rule.decision = requireDecision(raw.decision, `${path}.decision`);
    return rule;
  });

  const digest = createHash('sha256').update(source, 'utf8').digest('hex').slice(0, 12);
  return {
    id,
    version: `${id}@${digest}`,
    description: typeof doc.description === 'string' ? doc.description.trim() : '',
    tiers,
    fallback,
    rules,
  };
}

export function matchesActionType(pattern: string, actionType: string): boolean {
  return matchSegments(pattern.split('.'), actionType.split('.'));
}

function matchSegments(pattern: string[], segments: string[]): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) return segments.length === 0;
  if (head === '**') {
    for (let skip = 0; skip <= segments.length; skip += 1) {
      if (matchSegments(rest, segments.slice(skip))) return true;
    }
    return false;
  }
  const [segment, ...remaining] = segments;
  if (segment === undefined) return false;
  return (head === '*' || head === segment) && matchSegments(rest, remaining);
}

export interface Evaluation {
  tier: RiskTier;
  decision: Decision;
  reason: string;
  /** The rule's match pattern, or `fallback`. */
  rule: string;
  policyVersion: string;
}

/** The first matching rule wins; without a match the fallback applies. */
export function evaluate(policy: Policy, action: { type: string }): Evaluation {
  const rule = policy.rules.find((candidate) => matchesActionType(candidate.match, action.type));
  if (!rule) {
    return {
      tier: policy.fallback.tier,
      decision: policy.tiers[policy.fallback.tier],
      reason: policy.fallback.reason,
      rule: 'fallback',
      policyVersion: policy.version,
    };
  }
  return {
    tier: rule.tier,
    decision: rule.decision ?? policy.tiers[rule.tier],
    reason: rule.reason,
    rule: rule.match,
    policyVersion: policy.version,
  };
}
