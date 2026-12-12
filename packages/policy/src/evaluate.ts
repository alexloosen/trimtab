import { matchesActionType, matchesPath, matchesValue } from './patterns.ts';
import {
  DECISIONS,
  type Budget,
  type Decision,
  type Evaluation,
  type EvidenceCondition,
  type PathCondition,
  type PolicyDraft,
  type PolicyLike,
  type PolicyRule,
  type Proposal,
  type ProposalEvidence,
  type Usage,
} from './types.ts';

function stricter(a: Decision, b: Decision): Decision {
  return DECISIONS.indexOf(a) >= DECISIONS.indexOf(b) ? a : b;
}

function describeTarget(target: Record<string, string>): string {
  return Object.entries(target)
    .map(([field, pattern]) => `${field} ${pattern}`)
    .join(', ');
}

export function budgetUsage(budget: Budget, usage: Usage): number {
  return Object.entries(usage[budget.per])
    .filter(([type]) => matchesActionType(budget.match, type))
    .reduce((sum, [, count]) => sum + count, 0);
}

/** Whether every target constraint holds for the proposal's target (a missing field doesn't). */
export function targetFits(constraints: Record<string, string>, target: Record<string, unknown> | undefined): boolean {
  return Object.entries(constraints).every(([field, pattern]) => matchesValue(pattern, (target ?? {})[field]));
}

/** Whether touched file paths satisfy `any` / `only` / `none` glob constraints (fails closed when paths are absent). */
function pathsFit(condition: PathCondition, evidence: ProposalEvidence | undefined): boolean {
  const touched = evidence?.touchedPaths ?? [];
  if (touched.length === 0) return false;
  if (condition.any && !touched.some((file) => condition.any!.some((glob) => matchesPath(glob, file)))) return false;
  if (condition.only && !touched.every((file) => condition.only!.some((glob) => matchesPath(glob, file)))) return false;
  if (condition.none && touched.some((file) => condition.none!.some((glob) => matchesPath(glob, file)))) return false;
  return true;
}

/** A missing fact matters only if supplying it could change which rule wins. */
export function missingRuleFacts(policy: PolicyLike, proposal: Proposal): string[] {
  const missing: string[] = [];
  for (const rule of policy.rules) {
    if (ruleApplies(rule, proposal)) break;
    if (!ruleApplies({ ...rule, evidence: undefined, paths: undefined }, proposal)) continue;
    const evidence = proposal.evidence;
    const unknown: string[] = [];
    if (rule.paths && !evidence?.touchedPaths?.length) unknown.push('changed paths');
    else if (rule.paths && !pathsFit(rule.paths, evidence)) continue;
    let mismatch = false;
    for (const key of ['checksPassed', 'reviewerApproved'] as const) {
      if (rule.evidence?.[key] === undefined) continue;
      if (evidence?.[key] === undefined) unknown.push(key);
      else if (evidence[key] !== rule.evidence[key]) mismatch = true;
    }
    if (!mismatch && unknown.length) missing.push(`Missing ${unknown.join(', ')} for ${ruleLabel(rule)}.`);
  }
  return missing;
}

/** Whether verification facts match every required boolean fact (missing facts never satisfy `true` or `false`). */
function evidenceFits(condition: EvidenceCondition, evidence: ProposalEvidence | undefined): boolean {
  if (condition.checksPassed !== undefined && evidence?.checksPassed !== condition.checksPassed) return false;
  if (condition.reviewerApproved !== undefined && evidence?.reviewerApproved !== condition.reviewerApproved) return false;
  return true;
}

/**
 * Whether a rule applies: its type pattern, and its agent, target, paths and evidence if it names them.
 * A rule for one agent never applies to a proposal rated without an agent.
 */
export function ruleApplies(rule: PolicyRule, proposal: Proposal): boolean {
  if (!matchesActionType(rule.match, proposal.type)) return false;
  if (rule.agent !== undefined && rule.agent !== proposal.agentId) return false;
  if (rule.target !== undefined && !targetFits(rule.target, proposal.target)) return false;
  if (rule.paths !== undefined && !pathsFit(rule.paths, proposal.evidence)) return false;
  if (rule.evidence !== undefined && !evidenceFits(rule.evidence, proposal.evidence)) return false;
  return true;
}

/** How a rule is named in evaluations and the audit log: its pattern, then its scopes, if any. */
export function ruleLabel(rule: PolicyRule): string {
  const scope = [
    ...(rule.agent ? [`agent ${rule.agent}`] : []),
    ...Object.entries(rule.target ?? {}).map(([field, pattern]) => `${field} ${pattern}`),
    ...(rule.paths?.any ? [`paths.any ${rule.paths.any.join('|')}`] : []),
    ...(rule.paths?.only ? [`paths.only ${rule.paths.only.join('|')}`] : []),
    ...(rule.paths?.none ? [`paths.none ${rule.paths.none.join('|')}`] : []),
    ...(rule.evidence?.checksPassed !== undefined ? [`checksPassed=${String(rule.evidence.checksPassed)}`] : []),
    ...(rule.evidence?.reviewerApproved !== undefined ? [`reviewerApproved=${String(rule.evidence.reviewerApproved)}`] : []),
  ];
  return scope.length > 0 ? `${rule.match} (${scope.join(', ')})` : rule.match;
}

/** Why the agent may not propose this, or null if a capability covers it. */
function capabilityRefusal(policy: PolicyLike, proposal: Proposal & { agentId: string }): string | null {
  if (!policy.agents) return null;
  const grant = policy.agents[proposal.agentId];
  if (!grant) return `Agent ${proposal.agentId} has no capabilities in this policy.`;
  const candidates = grant.may.filter((capability) => matchesActionType(capability.match, proposal.type));
  if (candidates.length === 0) return `Agent ${proposal.agentId} may not propose ${proposal.type}.`;
  if (candidates.some((capability) => targetFits(capability.target, proposal.target))) return null;
  const allowed = candidates.map((capability) => describeTarget(capability.target)).join(' or ');
  return `Agent ${proposal.agentId} may propose ${proposal.type} only for ${allowed}.`;
}

/** Whether the agent may propose this type at all, regardless of target and budget (e.g. to offer it a tool). */
export function isGranted(policy: PolicyLike, agentId: string, type: string): boolean {
  if (!policy.agents) return true;
  return policy.agents[agentId]?.may.some((capability) => matchesActionType(capability.match, type)) ?? false;
}

/**
 * Rates a proposal in three steps, each of which can only make the decision stricter:
 * 1. the first rule that applies (its type, and its agent and target if it names them), or the
 *    fallback, gives tier, decision and reason; an action rated T1 that can't be undone counts as T2,
 *    since T1 promises reversibility (ADR 0017);
 * 2. without a capability for the agent, the action is denied;
 * 3. beyond a budget, the action is queued or denied as the budget says.
 * Capabilities and budgets need `proposal.agentId`; budgets also need `usage`.
 */
export function evaluate(policy: PolicyLike, proposal: Proposal, usage?: Usage): Evaluation {
  const rule = policy.rules.find((candidate) => ruleApplies(candidate, proposal));
  const rated = rule?.tier ?? policy.fallback.tier;
  const irreversible = rated === 'T1' && proposal.reversible === false;
  const tier = irreversible ? 'T2' : rated;
  const reason = rule?.reason ?? policy.fallback.reason;
  const base: Evaluation = {
    tier,
    decision: rule?.decision ?? policy.tiers[tier],
    reason: irreversible ? `${reason} Trimtab can't undo it, though, so it counts as T2.` : reason,
    rule: rule ? ruleLabel(rule) : 'fallback',
    limitedBy: null,
    policyVersion: policy.version ?? 'draft',
  };
  if (proposal.agentId === undefined) return base;

  const refusal = capabilityRefusal(policy, { ...proposal, agentId: proposal.agentId });
  if (refusal) return { ...base, decision: 'deny', reason: refusal, limitedBy: 'capability' };

  if (!usage) return base;
  // Every exceeded budget is considered, so the strictest one wins whatever their order.
  let result = base;
  for (const budget of policy.budgets) {
    if (!matchesActionType(budget.match, proposal.type)) continue;
    const used = budgetUsage(budget, usage);
    if (used < budget.max) continue;
    const decision = stricter(result.decision, budget.onExceed);
    if (decision === result.decision) continue;
    result = {
      ...base,
      decision,
      reason: `Budget exceeded: at most ${budget.max} ${budget.match} per ${budget.per} for each agent (${used} so far). ${budget.reason}`,
      limitedBy: 'budget',
    };
  }
  return result;
}

export type ApprovalEdit =
  | { kind: 'unchanged' | 'blocked'; explanation: string }
  | { kind: 'insert'; index: number; rule: PolicyRule; explanation: string };

/** Offer a narrow exception only when it cannot weaken a denial or override conditional evidence. */
export function requireApproval(policy: PolicyDraft, agentId: string, type: string, reversible?: boolean): ApprovalEdit {
  if (type === 'policy.change' || type.endsWith('.undo') || !isGranted(policy, agentId, type)) {
    return { kind: 'blocked', explanation: 'Check the agent’s grants and protected actions before changing approval.' };
  }
  const index = policy.rules.findIndex(rule =>
    matchesActionType(rule.match, type) && (!rule.agent || rule.agent === agentId));
  const first = policy.rules[index];
  const winner = first ? `Rule ${index + 1} · ${ruleLabel(first)}` : 'Fallback';
  if (first?.target || first?.paths || first?.evidence) {
    return { kind: 'blocked', explanation: `${winner} has conditions. Review that rule before adding a broader exception.` };
  }
  const current = evaluate({ ...policy, agents: null }, { agentId, type, reversible });
  if (current.decision === 'deny') return { kind: 'blocked', explanation: `${winner} denies this action.` };
  if (current.decision === 'queue') return { kind: 'unchanged', explanation: `${winner} already requires approval.` };
  const rule: PolicyRule = {
    match: type, agent: agentId, tier: current.tier, decision: 'queue', reason: `Require approval for ${agentId} to propose ${type}.`,
  };
  return {
    kind: 'insert', rule, index: first ? index : policy.rules.length,
    explanation: `${winner} currently allows this. Only ${agentId}’s permitted ${type} actions will require approval. Other agents keep their rules.`,
  };
}
