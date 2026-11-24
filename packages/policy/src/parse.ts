import { createHash } from 'node:crypto';
import { RISK_TIERS, type RiskTier } from '@trimtab/core';
import { parse } from 'yaml';
import { TYPE_PATTERN } from './patterns.ts';
import {
  BUDGET_PERIODS,
  DECISIONS,
  PolicyError,
  type AgentGrant,
  type Budget,
  type BudgetPeriod,
  type Capability,
  type Decision,
  type Policy,
  type PolicyRule,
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

function parseRule(raw: unknown, path: string): PolicyRule {
  const record = requireRecord(raw, path);
  rejectUnknownKeys(record, ['match', 'tier', 'reason', 'decision'], path);
  const rule: PolicyRule = {
    match: requireTypePattern(record.match, `${path}.match`),
    tier: requireTier(record.tier, `${path}.tier`),
    reason: requireString(record.reason, `${path}.reason`),
  };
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
  const constraints = record[keys[0]!] ?? {};
  const target: Record<string, string> = {};
  for (const [field, pattern] of Object.entries(requireRecord(constraints, `${path}.${match}`))) {
    if (!FIELD_PATTERN.test(field)) throw new PolicyError(`${path}.${match}.${field} is not a valid target field name`);
    target[field] = requireString(pattern, `${path}.${match}.${field}`);
  }
  return { match, target };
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

function parseBudget(raw: unknown, path: string): Budget {
  const record = requireRecord(raw, path);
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

/** Parses and validates a policy written in YAML. Throws PolicyError with the offending path. */
export function parsePolicy(source: string): Policy {
  let doc: unknown;
  try {
    doc = parse(source);
  } catch (error) {
    throw new PolicyError(`Invalid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(doc)) throw new PolicyError('A policy must be a YAML mapping');
  rejectUnknownKeys(doc, ['id', 'description', 'tiers', 'fallback', 'rules', 'agents', 'budgets'], 'policy');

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

  // Line endings are normalized first, so a Windows checkout gets the same version as everyone else.
  const digest = createHash('sha256').update(source.replace(/\r\n/g, '\n'), 'utf8').digest('hex').slice(0, 12);
  return {
    id,
    version: `${id}@${digest}`,
    description: typeof doc.description === 'string' ? doc.description.trim() : '',
    tiers,
    fallback,
    rules: rawRules.map((rule: unknown, i) => parseRule(rule, `policy.rules[${i}]`)),
    agents: parseAgents(doc.agents),
    budgets: rawBudgets.map((budget: unknown, i) => parseBudget(budget, `policy.budgets[${i}]`)),
  };
}
