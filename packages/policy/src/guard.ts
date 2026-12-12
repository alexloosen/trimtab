import { evaluate, ruleLabel } from './evaluate.ts';
import { matchesActionType } from './patterns.ts';
import { PolicyError, type PolicyLike, type PolicyRule } from './types.ts';

/** The action type that changes the policy itself (phase 4, ADR 0019). */
export const POLICY_CHANGE_TYPE = 'policy.change';

/** Undoing a policy change activates the version before it again (ADR 0027): a policy change too. */
export const POLICY_CHANGE_UNDO_TYPE = 'policy.change.undo';

/**
 * The policy can't lower the bar for changing itself: a change to it must stay T3 and wait for a
 * person. A policy that would let `policy.change` through below T3 or on its own is refused before it
 * is activated. One that refuses policy changes outright passes: it raises the bar, and the CLI can
 * still activate a policy for recovery.
 */
export function assertGuardsItsOwnChange(policy: PolicyLike): void {
  for (const type of [POLICY_CHANGE_TYPE, POLICY_CHANGE_UNDO_TYPE]) {
    // A scoped exception can win for a particular target even when the unscoped fallback is safe.
    for (const rule of policy.rules) {
      if (!matchesActionType(rule.match, type)) continue;
      if (!rule.agent && !rule.target && !rule.paths && !rule.evidence) break;
      if (rule.tier !== 'T3' || (rule.decision ?? policy.tiers.T3) === 'allow') {
        throw new PolicyError(`${type} must stay T3 and require approval even under scoped rule ${ruleLabel(rule)}`);
      }
    }
    const rating = evaluate(policy, { type, reversible: false });
    if (rating.tier !== 'T3') throw new PolicyError(`${type} must stay T3, but this policy rates it ${rating.tier} (rule ${rating.rule})`);
    if (rating.decision === 'allow') {
      throw new PolicyError(`${type} must wait for a person, but this policy lets it run on its own (rule ${rating.rule})`);
    }
  }
}

/** A rule that can never apply, because an earlier rule always applies first. */
export interface ShadowedRule {
  /** Its position in `rules`, from 0. */
  index: number;
  rule: string;
  /** The earlier rule that hides it. */
  by: string;
}

/**
 * Rules hidden behind earlier ones: the earlier rule covers every action type the later one does
 * (the same pattern, `**`, or a pattern matching the later one's literal type), applies to at least
 * the same agents and constrains the target no further. It errs on the side of silence: patterns
 * whose overlap it can't tell are not reported.
 */
export function shadowedRules(policy: PolicyLike): ShadowedRule[] {
  const result: ShadowedRule[] = [];
  policy.rules.forEach((later, index) => {
    const by = policy.rules.slice(0, index).find((earlier) => covers(earlier, later));
    if (by) result.push({ index, rule: ruleLabel(later), by: ruleLabel(by) });
  });
  return result;
}

function covers(earlier: PolicyRule, later: PolicyRule): boolean {
  const types = earlier.match === later.match || earlier.match === '**' || (!later.match.includes('*') && matchesActionType(earlier.match, later.match));
  if (!types) return false;
  if (earlier.agent !== undefined && earlier.agent !== later.agent) return false;
  if (earlier.paths !== undefined && JSON.stringify(earlier.paths) !== JSON.stringify(later.paths)) return false;
  if (earlier.evidence !== undefined && JSON.stringify(earlier.evidence) !== JSON.stringify(later.evidence)) return false;
  return Object.entries(earlier.target ?? {}).every(([field, pattern]) => later.target?.[field] === pattern);
}
