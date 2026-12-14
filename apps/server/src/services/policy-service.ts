import { basename } from 'node:path';
import {
  ConflictError,
  PermissionError,
  redactSensitiveText,
  RISK_TIERS,
  ValidationError,
  type Actor,
  type PolicySimulationItem,
  type PolicySimulationResult,
  type PolicyValidationResult,
  type PolicyValidationWarning,
  type PolicyVersion,
  type PolicyVersionWithSource,
  type RiskTier,
  type ShadowReport,
  type SimulationChangeKind,
} from '@trimtab/core';
import {
  activatePolicy,
  activePolicyVersion,
  countActiveAdmins,
  getPolicyVersion,
  listPolicyVersions,
  listRecentActionsForSimulation,
  readShadowReport,
  type Pool,
} from '@trimtab/db';
import { assertGuardsItsOwnChange, evaluate, missingRuleFacts, parsePolicy, PolicyError, shadowedRules, type Policy } from '@trimtab/policy';

import type { ActionService } from './action-service.ts';

/** How a policy file compares with the active policy when the server or the CLI starts. */
export type PolicyFileStatus =
  /** There was no policy yet; the file's became the first version. */
  | { kind: 'activated'; version: PolicyVersion }
  /** The file holds the active policy. */
  | { kind: 'current'; version: PolicyVersion }
  /** The file differs from the active policy, which stays active (ADR 0018). */
  | { kind: 'differs'; version: PolicyVersion; fileVersion: string };

export interface PolicyGovernanceStatus {
  activeAdminCount: number;
  directActivationAllowed: boolean;
  directActivationForced: boolean;
}

const DECISION_RANK: Record<'allow' | 'queue' | 'deny', number> = { allow: 0, queue: 1, deny: 2 };

function classifySimulationChange(
  current: { tier: RiskTier; decision: 'allow' | 'queue' | 'deny' },
  candidate: { tier: RiskTier; decision: 'allow' | 'queue' | 'deny' },
): SimulationChangeKind {
  const decisionDiff = DECISION_RANK[candidate.decision] - DECISION_RANK[current.decision];
  if (decisionDiff > 0) return 'stricter';
  if (decisionDiff < 0) return 'looser';
  const tierDiff = RISK_TIERS.indexOf(candidate.tier) - RISK_TIERS.indexOf(current.tier);
  if (tierDiff > 0) return 'stricter';
  if (tierDiff < 0) return 'looser';
  return 'unchanged';
}

/**
 * The policy's versions (ADR 0018): which one is active, the history, and activating a new one.
 * Rating actions reads the active version through a PolicySource.
 */
export class PolicyService {
  readonly #pool: Pool;
  readonly #independent: boolean;
  readonly #directActivate: boolean;
  readonly #shadowMode: { enabled: boolean; match: string[] };

  constructor(pool: Pool, options: { independent?: boolean; directActivate?: boolean; shadowMode?: { enabled: boolean; match: string[] } } = {}) {
    this.#pool = pool;
    this.#independent = Boolean(options.independent);
    this.#directActivate = !this.#independent && options.directActivate === true;
    this.#shadowMode = options.shadowMode ?? { enabled: false, match: [] };
  }

  /** Computes the Shadow Mode onboarding impact report from audited shadowed evaluations (Phase 9.3). */
  shadowReport(limit = 50): Promise<ShadowReport> {
    return readShadowReport(this.#pool, {
      enabled: this.#shadowMode.enabled,
      match: [...this.#shadowMode.match],
      limit,
    });
  }

  /**
   * Read-only replay simulator (Phase 9.3): evaluates the last N historical actions against both
   * the active policy and a validated candidate YAML policy without mutating any state.
   */
  async simulate(input: {
    source: string;
    activePolicy: Policy;
    actions: ActionService;
    limit?: number;
  }): Promise<PolicySimulationResult> {
    const candidate = checkedPolicy(input.source);
    const actions = await listRecentActionsForSimulation(this.#pool, input.limit ?? 100);
    let unchangedCount = 0;
    let stricterCount = 0;
    let looserCount = 0;
    let newlyAllowed = 0;
    let newlyQueued = 0;
    let newlyDenied = 0;
    const changed: PolicySimulationItem[] = [];

    const incomplete: PolicySimulationResult['incomplete'] = [];
    const knownTypes = new Set(input.actions.catalog.specs().map(spec => spec.type));
    for (const { action, facts } of actions) {
      const proposal = {
        type: action.type,
        agentId: action.agentId,
        target: action.target,
        reversible: input.actions.reversible(action.type),
        evidence: facts?.evidence,
      };
      const reason = !facts ? 'Historical proposal context unavailable.'
        : facts.redacted ? 'The original input was redacted.'
        : action.amendment ? 'The proposal was amended after evaluation.'
        : !knownTypes.has(action.type) ? 'Action type no longer configured.'
        : missingRuleFacts(input.activePolicy, proposal)[0] ?? missingRuleFacts(candidate, proposal)[0];
      if (!facts || reason) {
        incomplete.push({ actionId: action.id, caseId: action.caseId, type: action.type, reason: reason ?? 'Unknown context' });
        continue;
      }
      const rate = (policy: Policy) => input.actions.applyGuardrails(
        policy, action.type, action.target, action.payload, evaluate(policy, proposal, facts.usage),
      );
      const cur = rate(input.activePolicy);
      const next = rate(candidate);
      const change = classifySimulationChange(cur, next);
      if (change === 'unchanged') {
        unchangedCount++;
        continue;
      }
      if (change === 'stricter') stricterCount++;
      else looserCount++;

      if (cur.decision !== next.decision) {
        if (next.decision === 'allow') newlyAllowed++;
        else if (next.decision === 'queue') newlyQueued++;
        else newlyDenied++;
      }

      if (changed.length < 100) {
        changed.push({
          actionId: action.id,
          caseId: action.caseId,
          agentId: action.agentId,
          type: action.type,
          createdAt: action.createdAt,
          current: { tier: cur.tier, decision: cur.decision, rule: cur.rule, reason: cur.reason, limitedBy: cur.limitedBy },
          candidate: { tier: next.tier, decision: next.decision, rule: next.rule, reason: next.reason, limitedBy: next.limitedBy },
          change,
        });
      }
    }

    return {
      activeVersion: input.activePolicy.version,
      candidateVersion: candidate.version,
      replayedCount: actions.length - incomplete.length,
      incompleteCount: incomplete.length,
      incomplete: incomplete.slice(0, 100),
      unchangedCount,
      stricterCount,
      looserCount,
      newlyAllowed,
      newlyQueued,
      newlyDenied,
      changed,
    };
  }

  /** Whether solo-admin mode or explicit config allows direct policy activation without four-eyes T3 approval. */
  async governanceStatus(): Promise<PolicyGovernanceStatus> {
    const activeAdminCount = await countActiveAdmins(this.#pool);
    const directActivationForced = this.#directActivate;
    return {
      activeAdminCount,
      directActivationForced,
      directActivationAllowed: directActivationForced || (!this.#independent && activeAdminCount <= 1),
    };
  }

  /** Validates a candidate YAML policy without mutating state, flagging shadowed rules and ungranted managed roles. */
  validate(source: string, managedRoleIds: readonly string[]): PolicyValidationResult {
    try {
      const policy = checkedPolicy(source);
      const warnings: PolicyValidationWarning[] = [];
      if (policy.agents !== null) {
        for (const roleId of managedRoleIds) {
          const grant = policy.agents[roleId];
          if (!grant || grant.may.length === 0) {
            warnings.push({
              kind: 'ungranted_role',
              agentId: roleId,
              message: `Managed role "${roleId}" has no capabilities in this policy and will be denied all actions.`,
            });
          }
        }
      }
      return {
        valid: true,
        error: null,
        version: policy.version,
        shadowedRules: shadowedRules(policy),
        warnings,
      };
    } catch (error) {
      if (error instanceof ValidationError) {
        return {
          valid: false,
          error: error.message,
          version: null,
          shadowedRules: [],
          warnings: [],
        };
      }
      throw error;
    }
  }

  /**
   * Direct admin activation for solo-admin tenants or environments with TRIMTAB_POLICY_DIRECT_ACTIVATE=on.
   * Refuses with PermissionError when multiple active admins require four-eyes T3 approval.
   */
  async activateDirect(input: { source: string; reason: string; by: Actor; replaces: number | null }): Promise<PolicyVersionWithSource> {
    const { activeAdminCount, directActivationAllowed } = await this.governanceStatus();
    if (!directActivationAllowed) {
      throw new PermissionError(
        `Direct policy activation is disabled with ${activeAdminCount} active admins (four-eyes required). Propose a T3 policy change via POST /api/policy/changes instead.`,
      );
    }
    const reason = input.reason.trim();
    if (!reason) throw new ValidationError('Say why the policy changes');
    const proposed = checkedPolicy(input.source);
    const current = await this.active();
    if (current && current.seq === input.replaces && proposed.version === current.version) {
      throw new ValidationError('The submitted policy is already the active one; it changes nothing');
    }
    return this.activate({ source: input.source, reason, by: input.by, replaces: input.replaces });
  }

  /** Every version ever activated, the active one first. */
  history(): Promise<PolicyVersion[]> {
    return listPolicyVersions(this.#pool);
  }

  /** One version with its source. */
  get(seq: number): Promise<PolicyVersionWithSource> {
    return getPolicyVersion(this.#pool, seq);
  }

  /** The active version with its source; null before the first activation. */
  active(): Promise<PolicyVersionWithSource | null> {
    return activePolicyVersion(this.#pool);
  }

  /**
   * Validates a policy source and makes it the active policy. `replaces` is the version the
   * change was based on (null for the first); if another was activated since, it's a ConflictError.
   * An invalid source, or one that would lower the bar for changing the policy, is a
   * ValidationError naming the problem. `actionId`: the approved policy.change carried out (ADR 0019).
   */
  async activate(input: { source: string; reason: string; by: Actor; replaces: number | null; actionId?: string }): Promise<PolicyVersionWithSource> {
    const reason = redactSensitiveText(input.reason.trim());
    if (!reason) throw new ValidationError('Say why the policy changes');
    const policy = checkedPolicy(input.source);
    return activatePolicy(this.#pool, {
      policyId: policy.id,
      version: policy.version,
      source: input.source,
      reason,
      by: input.by,
      replaces: input.replaces,
      actionId: input.actionId ?? null,
    });
  }

  /**
   * Compares a policy file with the active policy. The reason recorded names the file without
   * its directory, so no local path ends up in the audit log. Without an active policy, the file's becomes
   * the first version; otherwise the active one stays, even if the file differs: the database, not
   * the file, says which policy applies.
   */
  async fromFile(source: string, file: string, by: Actor): Promise<PolicyFileStatus> {
    const fileVersion = checkedPolicy(source).version;
    const active = await this.active();
    if (active) return active.version === fileVersion ? { kind: 'current', version: active } : { kind: 'differs', version: active, fileVersion };
    try {
      return { kind: 'activated', version: await this.activate({ source, reason: `First policy, from ${basename(file)}`, by, replaces: null }) };
    } catch (error) {
      // Another process activated the first policy at the same moment; compare with that one.
      if (error instanceof ConflictError) return this.fromFile(source, file, by);
      throw error;
    }
  }
}

/** Parses a policy source and checks that it guards its own change; ValidationError if not. */
export function checkedPolicy(source: string): Policy {
  try {
    const policy = parsePolicy(source);
    assertGuardsItsOwnChange(policy);
    return policy;
  } catch (error) {
    if (error instanceof PolicyError) throw new ValidationError(`The policy is invalid: ${error.message}`);
    throw error;
  }
}
