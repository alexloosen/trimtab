import { isMap, isNode, parseDocument, stringify, type Pair } from 'yaml';
import { assertGuardsItsOwnChange, shadowedRules, type ShadowedRule } from './guard.ts';
import { insertRule } from './ramp.ts';
import { parsePolicyDraft } from './parse-draft.ts';
import {
  PolicyError,
  type AgentGrant,
  type Breaker,
  type Budget,
  type Capability,
  type CostBudget,
  type PolicyDraft,
  type PolicyGuardrails,
  type PolicyRule,
  type TrustRamp,
} from './types.ts';

function formatTarget(target: Record<string, string>): Record<string, string> {
  const entries = Object.entries(target).sort(([a], [b]) => a.localeCompare(b));
  return Object.fromEntries(entries);
}

function formatRule(rule: PolicyRule): Record<string, unknown> {
  return {
    match: rule.match,
    ...(rule.agent ? { agent: rule.agent } : {}),
    ...(rule.target && Object.keys(rule.target).length > 0 ? { target: formatTarget(rule.target) } : {}),
    ...(rule.paths ? { paths: rule.paths } : {}),
    ...(rule.evidence ? { evidence: rule.evidence } : {}),
    tier: rule.tier,
    ...(rule.decision ? { decision: rule.decision } : {}),
    reason: rule.reason,
  };
}

function formatCapability(capability: Capability): string | Record<string, Record<string, string>> {
  const keys = Object.keys(capability.target);
  if (keys.length === 0) return capability.match;
  return { [capability.match]: formatTarget(capability.target) };
}

function formatGrant(grant: AgentGrant): { may: (string | Record<string, Record<string, string>>)[] } {
  return { may: grant.may.map(formatCapability) };
}

function formatAgents(agents: Record<string, AgentGrant>): Record<string, { may: (string | Record<string, Record<string, string>>)[] }> {
  return Object.fromEntries(Object.entries(agents).map(([agentId, grant]) => [agentId, formatGrant(grant)]));
}

function formatBudget(budget: Budget): Record<string, unknown> {
  return {
    match: budget.match,
    max: budget.max,
    per: budget.per,
    ...(budget.onExceed === 'deny' ? { onExceed: 'deny' } : {}),
    reason: budget.reason,
  };
}

function formatCostBudget(budget: CostBudget): Record<string, unknown> {
  return {
    usd: budget.usd,
    per: budget.per,
    reason: budget.reason,
  };
}

function formatAllBudgets(budgets: readonly Budget[], costBudgets: readonly CostBudget[]): Record<string, unknown>[] {
  return [...budgets.map(formatBudget), ...costBudgets.map(formatCostBudget)];
}

function formatBreaker(breaker: Breaker): Record<string, unknown> {
  const base = {
    name: breaker.name,
    when: breaker.when,
  };
  const pause = breaker.pause !== 'agent' ? { pause: breaker.pause } : {};
  switch (breaker.when) {
    case 'repeat':
      return {
        ...base,
        ...(breaker.match !== '**' ? { match: breaker.match } : {}),
        count: breaker.count,
        minutes: breaker.minutes,
        ...pause,
        reason: breaker.reason,
      };
    case 'rejections':
      return {
        ...base,
        ...(breaker.match !== '**' ? { match: breaker.match } : {}),
        count: breaker.count,
        of: breaker.of,
        ...pause,
        reason: breaker.reason,
      };
    case 'failures':
      return {
        ...base,
        ...(breaker.match !== '**' ? { match: breaker.match } : {}),
        count: breaker.count,
        ...pause,
        reason: breaker.reason,
      };
    case 'cost':
      return {
        ...base,
        usd: breaker.usd,
        minutes: breaker.minutes,
        ...pause,
        reason: breaker.reason,
      };
  }
}

function formatTrustRamp(ramp: TrustRamp): Record<string, unknown> {
  return {
    match: ramp.match,
    after: ramp.after,
    reason: ramp.reason,
  };
}

function formatGuardrails(guardrails: PolicyGuardrails | undefined): Record<string, unknown> | null {
  if (!guardrails) return null;
  return {
    secrets: guardrails.secrets,
    pii: guardrails.pii,
    ...(guardrails.match.length > 0 ? { match: guardrails.match } : {}),
    ...(guardrails.customPatterns.length > 0 ? { customPatterns: guardrails.customPatterns } : {}),
  };
}

function normalizeGrant(grant: AgentGrant): unknown {
  return grant.may.map((cap) => ({ match: cap.match, target: formatTarget(cap.target) }));
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function keyNameOf(pair: Pair): string | null {
  const key = pair.key;
  if (isNode(key) && 'value' in key && typeof key.value === 'string') return key.value;
  return typeof key === 'string' ? key : null;
}

function pairSpan(source: string, pair: Pair, nextPairStart?: number): { start: number; end: number; indent: string } | null {
  const keyRange = isNode(pair.key) ? pair.key.range : null;
  const valRange = isNode(pair.value) ? pair.value.range : null;
  if (!keyRange) return null;
  const lineStart = source.lastIndexOf('\n', keyRange[0] - 1) + 1;
  const indent = /^[ \t]*/.exec(source.slice(lineStart, keyRange[0]))?.[0] ?? '';
  const rawEnd = valRange?.[2] ?? keyRange[2];
  const lineEnd = rawEnd > 0 ? source.indexOf('\n', rawEnd - 1) : -1;
  let end = lineEnd === -1 ? source.length : lineEnd + 1;
  if (nextPairStart !== undefined && end > nextPairStart) {
    end = source.lastIndexOf('\n', nextPairStart - 1) + 1;
  }
  return { start: lineStart, end, indent };
}

function indentBlock(yamlText: string, indent: string, newline: string): string {
  const trimmed = yamlText.trimEnd();
  if (!trimmed) return '';
  return (
    trimmed
      .split('\n')
      .map((line) => indent + line)
      .join(newline) + newline
  );
}

interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

/** Serializes a structured policy draft to clean YAML. */
export function serializePolicy(draft: PolicyDraft): string {
  const doc: Record<string, unknown> = {
    id: draft.id,
    ...(draft.description.trim() ? { description: draft.description.trim() } : {}),
    tiers: draft.tiers,
    fallback: draft.fallback,
    rules: draft.rules.map(formatRule),
    ...(draft.agents !== null ? { agents: formatAgents(draft.agents) } : {}),
  };
  const allBudgets = formatAllBudgets(draft.budgets, draft.costBudgets);
  if (allBudgets.length > 0) doc.budgets = allBudgets;
  if (draft.breakers.length > 0) doc.breakers = draft.breakers.map(formatBreaker);
  if (draft.trustRamp.length > 0) doc.trustRamp = draft.trustRamp.map(formatTrustRamp);
  const guardrails = formatGuardrails(draft.guardrails);
  if (guardrails) doc.guardrails = guardrails;
  return stringify(doc, { lineWidth: 0 });
}

/**
 * Applies structured policy edits onto `baseSource`, preserving comments and untouched sections so
 * the resulting diff highlights only what changed. Falls back to `serializePolicy` if `baseSource`
 * is not a block-style policy mapping.
 */
export function applyPolicyDraft(baseSource: string, draft: PolicyDraft): string {
  let base: PolicyDraft;
  try {
    base = parsePolicyDraft(baseSource);
  } catch {
    return serializePolicy(draft);
  }

  const normalizedBaseAgents =
    base.agents === null ? null : Object.entries(base.agents).map(([k, v]) => [k, normalizeGrant(v)]);
  const normalizedDraftAgents =
    draft.agents === null ? null : Object.entries(draft.agents).map(([k, v]) => [k, normalizeGrant(v)]);

  const unchanged =
    base.id === draft.id &&
    base.description.trim() === draft.description.trim() &&
    sameValue(base.tiers, draft.tiers) &&
    sameValue(base.fallback, draft.fallback) &&
    sameValue(base.rules.map(formatRule), draft.rules.map(formatRule)) &&
    sameValue(normalizedBaseAgents, normalizedDraftAgents) &&
    sameValue(formatAllBudgets(base.budgets, base.costBudgets), formatAllBudgets(draft.budgets, draft.costBudgets)) &&
    sameValue(base.breakers.map(formatBreaker), draft.breakers.map(formatBreaker)) &&
    sameValue(base.trustRamp.map(formatTrustRamp), draft.trustRamp.map(formatTrustRamp)) &&
    sameValue(formatGuardrails(base.guardrails), formatGuardrails(draft.guardrails));

  if (unchanged) return baseSource;

  if (draft.rules.length === base.rules.length + 1 && sameValue({ ...draft, rules: base.rules }, base)) {
    const index = draft.rules.findIndex((rule, i) => !sameValue(rule, base.rules[i]));
    const added = draft.rules[index];
    if (added && sameValue(draft.rules.slice(index + 1), base.rules.slice(index))) {
      const updated = insertRule(baseSource, added, index === base.rules.length ? -1 : index);
      if (updated) return updated;
    }
  }

  const doc = parseDocument(baseSource, { keepSourceTokens: true });
  if (!isMap(doc.contents) || doc.contents.flow) return serializePolicy(draft);

  const newline = baseSource.includes('\r\n') ? '\r\n' : '\n';
  const topPairs = doc.contents.items;
  const edits: TextEdit[] = [];
  const appends: string[] = [];

  const setOrAppendSection = (key: string, formatted: unknown | null) => {
    const idx = topPairs.findIndex((pair) => keyNameOf(pair) === key);
    if (idx === -1) {
      if (formatted !== null) {
        appends.push(stringify({ [key]: formatted }, { lineWidth: 0 }).trimEnd());
      }
      return true;
    }
    const nextPair = topPairs[idx + 1];
    const nextStart = nextPair && isNode(nextPair.key) && nextPair.key.range ? nextPair.key.range[0] : undefined;
    const span = pairSpan(baseSource, topPairs[idx]!, nextStart);
    if (!span) return false;
    edits.push({
      start: span.start,
      end: span.end,
      replacement: formatted === null ? '' : indentBlock(stringify({ [key]: formatted }, { lineWidth: 0 }), span.indent, newline),
    });
    return true;
  };

  if (base.id !== draft.id && !setOrAppendSection('id', draft.id)) return serializePolicy(draft);
  if (base.description.trim() !== draft.description.trim()) {
    const ok = setOrAppendSection('description', draft.description.trim() ? draft.description.trim() : null);
    if (!ok) return serializePolicy(draft);
  }
  if (!sameValue(base.tiers, draft.tiers) && !setOrAppendSection('tiers', draft.tiers)) return serializePolicy(draft);
  if (!sameValue(base.fallback, draft.fallback) && !setOrAppendSection('fallback', draft.fallback)) return serializePolicy(draft);
  if (!sameValue(base.rules.map(formatRule), draft.rules.map(formatRule))) {
    if (!setOrAppendSection('rules', draft.rules.map(formatRule))) return serializePolicy(draft);
  }

  // Agents: surgical per-agent splices when both base and draft have a block agents map.
  if (draft.agents === null) {
    if (base.agents !== null && !setOrAppendSection('agents', null)) return serializePolicy(draft);
  } else if (base.agents === null || Object.keys(draft.agents).length === 0) {
    if (!setOrAppendSection('agents', formatAgents(draft.agents))) return serializePolicy(draft);
  } else if (!sameValue(normalizedBaseAgents, normalizedDraftAgents)) {
    const agentsPairIdx = topPairs.findIndex((pair) => keyNameOf(pair) === 'agents');
    const agentsNode = agentsPairIdx === -1 ? null : topPairs[agentsPairIdx]?.value;
    if (!isMap(agentsNode) || agentsNode.flow) {
      if (!setOrAppendSection('agents', formatAgents(draft.agents))) return serializePolicy(draft);
    } else {
      const agentPairs = agentsNode.items;
      const nextTop = topPairs[agentsPairIdx + 1];
      const nextTopStart = nextTop && isNode(nextTop.key) && nextTop.key.range ? nextTop.key.range[0] : undefined;
      const agentsSpan = pairSpan(baseSource, topPairs[agentsPairIdx]!, nextTopStart);
      if (!agentsSpan) return serializePolicy(draft);

      const childIndent =
        agentPairs[0] && isNode(agentPairs[0].key) && agentPairs[0].key.range
          ? (/^[ \t]*/.exec(baseSource.slice(baseSource.lastIndexOf('\n', agentPairs[0].key.range[0] - 1) + 1, agentPairs[0].key.range[0]))?.[0] ?? '  ')
          : `${agentsSpan.indent}  `;

      for (let i = 0; i < agentPairs.length; i++) {
        const pair = agentPairs[i]!;
        const agentId = keyNameOf(pair);
        if (!agentId) return serializePolicy(draft);
        const nextAgent = agentPairs[i + 1];
        const nextAgentStart = nextAgent && isNode(nextAgent.key) && nextAgent.key.range ? nextAgent.key.range[0] : nextTopStart;
        const span = pairSpan(baseSource, pair, nextAgentStart);
        if (!span) return serializePolicy(draft);

        const nextGrant = draft.agents[agentId];
        if (!nextGrant) {
          edits.push({ start: span.start, end: span.end, replacement: '' });
        } else {
          const prevGrant = base.agents[agentId];
          if (!prevGrant || !sameValue(normalizeGrant(prevGrant), normalizeGrant(nextGrant))) {
            edits.push({
              start: span.start,
              end: span.end,
              replacement: indentBlock(stringify({ [agentId]: formatGrant(nextGrant) }, { lineWidth: 0 }), span.indent, newline),
            });
          }
        }
      }

      const addedAgents = Object.entries(draft.agents).filter(([agentId]) => !(agentId in base.agents!));
      if (addedAgents.length > 0) {
        const needsLeadingNewline = agentsSpan.end === baseSource.length && !baseSource.endsWith('\n');
        const addedYaml =
          (needsLeadingNewline ? newline : '') +
          addedAgents
            .map(([agentId, grant]) => indentBlock(stringify({ [agentId]: formatGrant(grant) }, { lineWidth: 0 }), childIndent, newline))
            .join('');
        edits.push({ start: agentsSpan.end, end: agentsSpan.end, replacement: addedYaml });
      }
    }
  }

  const nextBudgets = formatAllBudgets(draft.budgets, draft.costBudgets);
  const prevBudgets = formatAllBudgets(base.budgets, base.costBudgets);
  if (!sameValue(prevBudgets, nextBudgets)) {
    if (!setOrAppendSection('budgets', nextBudgets.length === 0 ? null : nextBudgets)) return serializePolicy(draft);
  }

  if (!sameValue(base.breakers.map(formatBreaker), draft.breakers.map(formatBreaker))) {
    if (!setOrAppendSection('breakers', draft.breakers.length === 0 ? null : draft.breakers.map(formatBreaker))) {
      return serializePolicy(draft);
    }
  }

  if (!sameValue(base.trustRamp.map(formatTrustRamp), draft.trustRamp.map(formatTrustRamp))) {
    if (!setOrAppendSection('trustRamp', draft.trustRamp.length === 0 ? null : draft.trustRamp.map(formatTrustRamp))) {
      return serializePolicy(draft);
    }
  }

  const prevGuardrails = formatGuardrails(base.guardrails);
  const nextGuardrails = formatGuardrails(draft.guardrails);
  if (!sameValue(prevGuardrails, nextGuardrails)) {
    if (!setOrAppendSection('guardrails', nextGuardrails)) {
      return serializePolicy(draft);
    }
  }

  let result = baseSource;
  // Apply from bottom to top; when start === end (insertions at section end), apply after deletions/replacements ending there.
  edits.sort((a, b) => (b.start !== a.start ? b.start - a.start : b.end - a.end));
  for (const edit of edits) {
    result = result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  }

  if (appends.length > 0) {
    const normalized = result.replace(/(?:\r?\n)+$/, '');
    result = `${normalized}${newline}${newline}${appends.join(`${newline}${newline}`).replace(/\r?\n/g, newline)}${newline}`;
  }
  return result;
}

export interface DraftValidationResult {
  valid: boolean;
  error: string | null;
  draft: PolicyDraft | null;
  shadowedRules: ShadowedRule[];
}

/** Browser-safe policy validation: checks YAML schema, self-change guard, and shadowed rules. */
export function validatePolicyDraft(source: string): DraftValidationResult {
  try {
    const draft = parsePolicyDraft(source);
    assertGuardsItsOwnChange(draft);
    return { valid: true, error: null, draft, shadowedRules: shadowedRules(draft) };
  } catch (error) {
    return {
      valid: false,
      error: error instanceof PolicyError ? error.message : String(error),
      draft: null,
      shadowedRules: [],
    };
  }
}
