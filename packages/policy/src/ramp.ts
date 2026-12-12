import { isNode, isSeq, parseDocument, stringify } from 'yaml';
import { matchesActionType } from './patterns.ts';
import { PolicyError, type Policy, type PolicyRule, type TrustRamp } from './types.ts';

/** The trust ramp entry that covers an action type, if any (the first one, like rules). */
export function trustRampFor(policy: Policy, type: string): TrustRamp | undefined {
  return policy.trustRamp.find((ramp) => matchesActionType(ramp.match, type));
}

/**
 * The policy source with one more rule, placed before the first rule that could apply to the
 * agent's actions of this type, so it takes effect (ADR 0020). The rule is inserted as text above
 * that rule and the comments right above it, so everything else in the file stays as it was and
 * the diff an approver reads shows only the new rule.
 */
export function withRuleFor(source: string, policy: Policy, rule: PolicyRule & { agent: string }): string {
  const index = policy.rules.findIndex(
    (existing) => matchesActionType(existing.match, rule.match) && (existing.agent === undefined || existing.agent === rule.agent),
  );
  const updated = insertRule(source, rule, index);
  if (!updated) throw new PolicyError('The trust ramp needs policy.rules as a list written one rule per entry ("- match: ...")');
  return updated;
}

/** Preserve existing rule text and attached comments. A negative index appends a rule. */
export function insertRule(source: string, rule: PolicyRule, index: number): string | undefined {
  const rules = parseDocument(source, { keepSourceTokens: true }).get('rules');
  if (!isSeq(rules) || rules.flow || rules.items.length === 0) return undefined;
  const newline = source.includes('\r\n') ? '\r\n' : '\n';
  const block = (indent: string) =>
    stringify([rule], { lineWidth: 0 })
      .trimEnd()
      .split('\n')
      .map((line) => indent + line)
      .join(newline) + newline;

  if (index === -1) {
    // Nothing covers the type yet: the rule goes after the last one.
    const end = rangeOf(rules.items.at(-1))?.[2] ?? source.length;
    const lineEnd = source.indexOf('\n', end - 1);
    const at = lineEnd === -1 ? source.length : lineEnd + 1;
    return source.slice(0, at) + (lineEnd === -1 ? newline : '') + block(indentOf(source, rangeOf(rules.items[0])?.[0] ?? 0)) + source.slice(at);
  }
  const start = rangeOf(rules.items[index])?.[0];
  if (start === undefined) throw new PolicyError('Could not place the rule in the policy source');
  const indent = indentOf(source, start);
  let at = source.lastIndexOf('\n', start - 1) + 1;
  // Comments right above the rule belong to it; the new rule goes above them.
  for (;;) {
    const previousStart = source.lastIndexOf('\n', at - 2) + 1;
    const previous = source.slice(previousStart, at).trim();
    if (at === 0 || !previous.startsWith('#')) break;
    at = previousStart;
  }
  return source.slice(0, at) + block(indent) + source.slice(at);
}

/** Where a parsed YAML node sits in the source: start, value end, node end. */
function rangeOf(item: unknown): [number, number, number] | undefined {
  return isNode(item) ? (item.range ?? undefined) : undefined;
}

/** The indentation of the list entry whose content starts at `offset`: the spaces before its "-". */
function indentOf(source: string, offset: number): string {
  const lineStart = source.lastIndexOf('\n', offset - 1) + 1;
  return /^[ \t]*/.exec(source.slice(lineStart, offset))?.[0] ?? '';
}
