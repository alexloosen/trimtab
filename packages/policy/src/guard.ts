import { evaluate } from './evaluate.ts';
import { PolicyError, type Policy } from './types.ts';

/** The action type that changes the policy itself (phase 4, ADR 0019). */
export const POLICY_CHANGE_TYPE = 'policy.change';

/**
 * The policy can't lower the bar for changing itself: a change to it must stay T3 and wait for a
 * person. A policy that would let `policy.change` through below T3 or on its own is refused before it
 * is activated. One that refuses policy changes outright passes: it raises the bar, and the CLI can
 * still activate a policy for recovery.
 */
export function assertGuardsItsOwnChange(policy: Policy): void {
  const rating = evaluate(policy, { type: POLICY_CHANGE_TYPE, reversible: false });
  if (rating.tier !== 'T3') {
    throw new PolicyError(`${POLICY_CHANGE_TYPE} must stay T3, but this policy rates it ${rating.tier} (rule ${rating.rule})`);
  }
  if (rating.decision === 'allow') {
    throw new PolicyError(`${POLICY_CHANGE_TYPE} must wait for a person, but this policy lets it run on its own (rule ${rating.rule})`);
  }
}
