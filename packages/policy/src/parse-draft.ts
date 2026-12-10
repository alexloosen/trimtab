import {
  GUARDRAIL_ACTIONS,
  GUARDRAIL_KINDS,
  RISK_TIERS,
  type CustomGuardrailPattern,
  type GuardrailAction,
  type GuardrailKind,
  type RiskTier,
} from '@trimtab/core/domain';
import { parse } from 'yaml';
import { TYPE_PATTERN } from './patterns.ts';
import {
  BREAKER_CONDITIONS,
  BREAKER_SCOPES,
  BUDGET_PERIODS,
  COST_PERIODS,
  DECISIONS,
  DEFAULT_POLICY_GUARDRAILS,
  PolicyError,
  type AgentGrant,
  type Breaker,
  type BreakerCondition,
  type BreakerScope,
  type Budget,
  type BudgetPeriod,
  type Capability,
  type CostBudget,
  type CostPeriod,
  type Decision,
  type EvidenceCondition,
  type PathCondition,
  type PolicyDraft,
  type PolicyGuardrails,
  type PolicyRule,
  type TrustRamp,
} from './types.ts';

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const FIELD_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireRecord(value: unknown, path: string): Record<string, unknown> {
  if (!isRecord(value)) throw new PolicyError(`${path} must be a mapping`);
  return value;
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

function requireTypePattern(value: unknown, path: string): string {
  const pattern = requireString(value, path);
  if (!TYPE_PATTERN.test(pattern)) throw new PolicyError(`${path} "${pattern}" is not a valid action type pattern`);
  return pattern;
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new PolicyError(`${path}.${key} is not a known field`);
  }
}

/** Target field → value pattern, as in capabilities and scoped rules. */
function parseTargetConstraints(raw: unknown, path: string): Record<string, string> {
  const target: Record<string, string> = {};
  for (const [field, pattern] of Object.entries(requireRecord(raw ?? {}, path))) {
    if (!FIELD_PATTERN.test(field)) throw new PolicyError(`${path}.${field} is not a valid target field name`);
    target[field] = requireString(pattern, `${path}.${field}`);
  }
  return target;
}

function parsePathGlobs(raw: unknown, path: string): string[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new PolicyError(`${path} must be a non-empty list of path globs`);
  return raw.map((item, i) => requireString(item, `${path}[${i}]`).trim());
}

function parsePathCondition(raw: unknown, path: string): PathCondition {
  const record = requireRecord(raw, path);
  rejectUnknownKeys(record, ['any', 'only', 'none'], path);
  const cond: PathCondition = {};
  if (record.any !== undefined) cond.any = parsePathGlobs(record.any, `${path}.any`);
  if (record.only !== undefined) cond.only = parsePathGlobs(record.only, `${path}.only`);
  if (record.none !== undefined) cond.none = parsePathGlobs(record.none, `${path}.none`);
  if (!cond.any && !cond.only && !cond.none) {
    throw new PolicyError(`${path} must name at least one of any, only, or none`);
  }
  return cond;
}

function parseEvidenceCondition(raw: unknown, path: string): EvidenceCondition {
  const record = requireRecord(raw, path);
  rejectUnknownKeys(record, ['checksPassed', 'reviewerApproved'], path);
  const cond: EvidenceCondition = {};
  if (record.checksPassed !== undefined) {
    if (typeof record.checksPassed !== 'boolean') throw new PolicyError(`${path}.checksPassed must be true or false`);
    cond.checksPassed = record.checksPassed;
  }
  if (record.reviewerApproved !== undefined) {
    if (typeof record.reviewerApproved !== 'boolean') throw new PolicyError(`${path}.reviewerApproved must be true or false`);
    cond.reviewerApproved = record.reviewerApproved;
  }
  if (cond.checksPassed === undefined && cond.reviewerApproved === undefined) {
    throw new PolicyError(`${path} must name at least one of checksPassed or reviewerApproved`);
  }
  return cond;
}

function parseRule(raw: unknown, path: string): PolicyRule {
  const record = requireRecord(raw, path);
  rejectUnknownKeys(record, ['match', 'agent', 'target', 'paths', 'evidence', 'tier', 'reason', 'decision'], path);
  const rule: PolicyRule = {
    match: requireTypePattern(record.match, `${path}.match`),
    tier: requireTier(record.tier, `${path}.tier`),
    reason: requireString(record.reason, `${path}.reason`),
  };
  if (record.agent !== undefined) {
    const agent = requireString(record.agent, `${path}.agent`);
    if (!ID_PATTERN.test(agent)) throw new PolicyError(`${path}.agent "${agent}" is not a valid agent id`);
    rule.agent = agent;
  }
  if (record.target !== undefined) {
    const target = parseTargetConstraints(record.target, `${path}.target`);
    if (Object.keys(target).length === 0) throw new PolicyError(`${path}.target must name at least one field`);
    rule.target = target;
  }
  if (record.paths !== undefined) rule.paths = parsePathCondition(record.paths, `${path}.paths`);
  if (record.evidence !== undefined) rule.evidence = parseEvidenceCondition(record.evidence, `${path}.evidence`);
  if (record.decision !== undefined) rule.decision = requireDecision(record.decision, `${path}.decision`);
  return rule;
}

/** `- mail.send` or `- git.push: { branch: "agent/*" }`. */
function parseCapability(raw: unknown, path: string): Capability {
  if (typeof raw === 'string') return { match: requireTypePattern(raw, path), target: {} };
  const record = requireRecord(raw, path);
  const keys = Object.keys(record);
  if (keys.length !== 1) throw new PolicyError(`${path} must be an action type, or one action type mapped to target constraints`);
  const match = requireTypePattern(keys[0], path);
  return { match, target: parseTargetConstraints(record[keys[0]!], `${path}.${match}`) };
}

function parseAgents(raw: unknown): Record<string, AgentGrant> | null {
  if (raw === undefined || raw === null) return null;
  const agents: Record<string, AgentGrant> = {};
  for (const [agentId, grant] of Object.entries(requireRecord(raw, 'policy.agents'))) {
    const path = `policy.agents.${agentId}`;
    if (!ID_PATTERN.test(agentId)) throw new PolicyError(`${path} is not a valid agent id`);
    const record = requireRecord(grant, path);
    rejectUnknownKeys(record, ['may'], path);
    if (!Array.isArray(record.may)) throw new PolicyError(`${path}.may must be a list of action types`);
    agents[agentId] = { may: record.may.map((capability: unknown, i) => parseCapability(capability, `${path}.may[${i}]`)) };
  }
  return agents;
}

function parseCostBudget(record: Record<string, unknown>, path: string): CostBudget {
  rejectUnknownKeys(record, ['usd', 'per', 'reason'], path);
  if (typeof record.usd !== 'number' || !(record.usd > 0)) throw new PolicyError(`${path}.usd must be a positive number`);
  if (!COST_PERIODS.includes(record.per as CostPeriod)) throw new PolicyError(`${path}.per must be one of ${COST_PERIODS.join(', ')}`);
  return { usd: record.usd, per: record.per as CostPeriod, reason: requireString(record.reason, `${path}.reason`) };
}

function parseBudget(record: Record<string, unknown>, path: string): Budget {
  rejectUnknownKeys(record, ['match', 'max', 'per', 'onExceed', 'reason'], path);
  if (!Number.isInteger(record.max) || (record.max as number) < 0) throw new PolicyError(`${path}.max must be a whole number of 0 or more`);
  if (!BUDGET_PERIODS.includes(record.per as BudgetPeriod)) throw new PolicyError(`${path}.per must be one of ${BUDGET_PERIODS.join(', ')}`);
  const onExceed = record.onExceed ?? 'queue';
  if (onExceed !== 'queue' && onExceed !== 'deny') throw new PolicyError(`${path}.onExceed must be queue or deny`);
  return {
    match: requireTypePattern(record.match, `${path}.match`),
    max: record.max as number,
    per: record.per as BudgetPeriod,
    onExceed,
    reason: requireString(record.reason, `${path}.reason`),
  };
}

function positiveInteger(value: unknown, path: string): number {
  if (!Number.isInteger(value) || (value as number) < 1) throw new PolicyError(`${path} must be a whole number of 1 or more`);
  return value as number;
}

function parseTrustRamp(raw: unknown, path: string): TrustRamp {
  const record = requireRecord(raw, path);
  rejectUnknownKeys(record, ['match', 'after', 'reason'], path);
  const after = positiveInteger(record.after, `${path}.after`);
  if (after < 2) throw new PolicyError(`${path}.after must be 2 or more: one approval is no track record`);
  return { match: requireTypePattern(record.match, `${path}.match`), after, reason: requireString(record.reason, `${path}.reason`) };
}

const BREAKER_FIELDS: Record<BreakerCondition, readonly string[]> = {
  repeat: ['match', 'count', 'minutes'],
  rejections: ['match', 'count', 'of'],
  failures: ['match', 'count'],
  cost: ['usd', 'minutes'],
};

function parseBreaker(raw: unknown, path: string): Breaker {
  const record = requireRecord(raw, path);
  const when = record.when as BreakerCondition;
  if (!BREAKER_CONDITIONS.includes(when)) throw new PolicyError(`${path}.when must be one of ${BREAKER_CONDITIONS.join(', ')}`);
  rejectUnknownKeys(record, ['name', 'when', 'pause', 'reason', ...BREAKER_FIELDS[when]], path);
  const name = requireString(record.name, `${path}.name`);
  if (!ID_PATTERN.test(name)) throw new PolicyError(`${path}.name must be lower case letters, digits, ".", "_" or "-"`);
  const pause = (record.pause ?? 'agent') as BreakerScope;
  if (!BREAKER_SCOPES.includes(pause)) throw new PolicyError(`${path}.pause must be one of ${BREAKER_SCOPES.join(', ')}`);
  const base = { name, pause, reason: requireString(record.reason, `${path}.reason`) };
  const match = () => (record.match === undefined ? '**' : requireTypePattern(record.match, `${path}.match`));
  switch (when) {
    case 'repeat':
      return {
        ...base,
        when,
        match: match(),
        count: positiveInteger(record.count, `${path}.count`),
        minutes: positiveInteger(record.minutes, `${path}.minutes`),
      };
    case 'rejections': {
      const count = positiveInteger(record.count, `${path}.count`);
      const of = positiveInteger(record.of, `${path}.of`);
      if (of < count) throw new PolicyError(`${path}.of must be at least count`);
      return { ...base, when, match: match(), count, of };
    }
    case 'failures':
      return { ...base, when, match: match(), count: positiveInteger(record.count, `${path}.count`) };
    case 'cost': {
      if (typeof record.usd !== 'number' || !(record.usd > 0)) throw new PolicyError(`${path}.usd must be a positive number`);
      return { ...base, when, usd: record.usd, minutes: positiveInteger(record.minutes, `${path}.minutes`) };
    }
  }
}

function requireGuardrailAction(value: unknown, path: string): GuardrailAction {
  if (typeof value !== 'string' || !(GUARDRAIL_ACTIONS as readonly string[]).includes(value)) {
    throw new PolicyError(`${path} must be one of ${GUARDRAIL_ACTIONS.join(', ')}`);
  }
  return value as GuardrailAction;
}

function parseGuardrails(raw: unknown): PolicyGuardrails | undefined {
  if (raw === undefined) return undefined;
  const record = requireRecord(raw, 'policy.guardrails');
  rejectUnknownKeys(record, ['secrets', 'pii', 'match', 'customPatterns'], 'policy.guardrails');
  const secrets = record.secrets === undefined ? DEFAULT_POLICY_GUARDRAILS.secrets : requireGuardrailAction(record.secrets, 'policy.guardrails.secrets');
  const pii = record.pii === undefined ? DEFAULT_POLICY_GUARDRAILS.pii : requireGuardrailAction(record.pii, 'policy.guardrails.pii');
  const match: string[] = [];
  if (record.match !== undefined) {
    if (!Array.isArray(record.match)) throw new PolicyError('policy.guardrails.match must be a list');
    for (let i = 0; i < record.match.length; i++) {
      const pattern = requireString(record.match[i], `policy.guardrails.match[${i}]`);
      if (!TYPE_PATTERN.test(pattern)) throw new PolicyError(`policy.guardrails.match[${i}]: "${pattern}" is not a valid action pattern`);
      match.push(pattern);
    }
  }
  const customPatterns: CustomGuardrailPattern[] = [];
  if (record.customPatterns !== undefined) {
    if (!Array.isArray(record.customPatterns)) throw new PolicyError('policy.guardrails.customPatterns must be a list');
    for (let i = 0; i < record.customPatterns.length; i++) {
      const itemPath = `policy.guardrails.customPatterns[${i}]`;
      const item = requireRecord(record.customPatterns[i], itemPath);
      rejectUnknownKeys(item, ['name', 'kind', 'pattern'], itemPath);
      const name = requireString(item.name, `${itemPath}.name`);
      if (!ID_PATTERN.test(name)) throw new PolicyError(`${itemPath}.name must be lower case letters, digits, ".", "_" or "-"`);
      const kind = item.kind;
      if (typeof kind !== 'string' || !(GUARDRAIL_KINDS as readonly string[]).includes(kind)) {
        throw new PolicyError(`${itemPath}.kind must be one of ${GUARDRAIL_KINDS.join(', ')}`);
      }
      const pattern = requireString(item.pattern, `${itemPath}.pattern`);
      if (pattern.length > 200) throw new PolicyError(`${itemPath}.pattern is too long (max 200 chars)`);
      try {
        new RegExp(pattern);
      } catch (error) {
        throw new PolicyError(`${itemPath}.pattern is not a valid regular expression: ${error instanceof Error ? error.message : String(error)}`);
      }
      customPatterns.push({ name, kind: kind as GuardrailKind, pattern });
    }
  }
  return { secrets, pii, match, customPatterns };
}

/** Parses and validates policy YAML without Node-only hashing; browser-safe. Throws PolicyError on invalid input. */
export function parsePolicyDraft(source: string): PolicyDraft {
  let doc: unknown;
  try {
    doc = parse(source);
  } catch (error) {
    throw new PolicyError(`Invalid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(doc)) throw new PolicyError('A policy must be a YAML mapping');
  rejectUnknownKeys(doc, ['id', 'description', 'tiers', 'fallback', 'rules', 'agents', 'budgets', 'breakers', 'trustRamp', 'guardrails'], 'policy');

  const id = requireString(doc.id, 'policy.id');
  if (!ID_PATTERN.test(id)) throw new PolicyError('policy.id must be lower case letters, digits, ".", "_" or "-"');

  if (!isRecord(doc.tiers)) throw new PolicyError('policy.tiers must map every tier to a decision');
  rejectUnknownKeys(doc.tiers, RISK_TIERS, 'policy.tiers');
  const tierSource = doc.tiers;
  const tiers = Object.fromEntries(RISK_TIERS.map((tier) => [tier, requireDecision(tierSource[tier], `policy.tiers.${tier}`)])) as Record<
    RiskTier,
    Decision
  >;

  const fallbackSource = requireRecord(doc.fallback, 'policy.fallback');
  rejectUnknownKeys(fallbackSource, ['tier', 'reason'], 'policy.fallback');
  const fallback = {
    tier: requireTier(fallbackSource.tier, 'policy.fallback.tier'),
    reason: requireString(fallbackSource.reason, 'policy.fallback.reason'),
  };

  const rawRules = doc.rules ?? [];
  if (!Array.isArray(rawRules)) throw new PolicyError('policy.rules must be a list');
  const rawBudgets = doc.budgets ?? [];
  if (!Array.isArray(rawBudgets)) throw new PolicyError('policy.budgets must be a list');
  // A budget with usd limits model cost; one with max limits actions.
  const budgetRecords = rawBudgets.map((budget: unknown, i) => ({
    record: requireRecord(budget, `policy.budgets[${i}]`),
    path: `policy.budgets[${i}]`,
  }));
  const rawBreakers = doc.breakers ?? [];
  if (!Array.isArray(rawBreakers)) throw new PolicyError('policy.breakers must be a list');
  const breakers = rawBreakers.map((breaker: unknown, i) => parseBreaker(breaker, `policy.breakers[${i}]`));
  const duplicate = breakers.find((breaker, i) => breakers.findIndex((other) => other.name === breaker.name) !== i);
  if (duplicate) throw new PolicyError(`policy.breakers: the name ${duplicate.name} is used twice`);

  const rawRamp = doc.trustRamp ?? [];
  if (!Array.isArray(rawRamp)) throw new PolicyError('policy.trustRamp must be a list');

  return {
    id,
    description: typeof doc.description === 'string' ? doc.description.trim() : '',
    tiers,
    fallback,
    rules: rawRules.map((rule: unknown, i) => parseRule(rule, `policy.rules[${i}]`)),
    agents: parseAgents(doc.agents),
    budgets: budgetRecords.filter(({ record }) => record.usd === undefined).map(({ record, path }) => parseBudget(record, path)),
    costBudgets: budgetRecords.filter(({ record }) => record.usd !== undefined).map(({ record, path }) => parseCostBudget(record, path)),
    breakers,
    trustRamp: rawRamp.map((ramp: unknown, i) => parseTrustRamp(ramp, `policy.trustRamp[${i}]`)),
    ...(doc.guardrails !== undefined ? { guardrails: parseGuardrails(doc.guardrails) } : {}),
  };
}
