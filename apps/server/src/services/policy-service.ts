import { basename } from 'node:path';
import {
  ConflictError,
  PermissionError,
  ValidationError,
  type Actor,
  type PolicyValidationResult,
  type PolicyValidationWarning,
  type PolicyVersion,
  type PolicyVersionWithSource,
} from '@trimtab/core';
import { activatePolicy, activePolicyVersion, countActiveAdmins, getPolicyVersion, listPolicyVersions, type Pool } from '@trimtab/db';
import { assertGuardsItsOwnChange, parsePolicy, PolicyError, shadowedRules, type Policy } from '@trimtab/policy';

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

/**
 * The policy's versions (ADR 0018): which one is active, the history, and activating a new one.
 * Rating actions reads the active version through a PolicySource.
 */
export class PolicyService {
  readonly #pool: Pool;
  readonly #directActivate: boolean;

  constructor(pool: Pool, options: { directActivate?: boolean } = {}) {
    this.#pool = pool;
    this.#directActivate = options.directActivate === true;
  }

  /** Whether solo-admin mode or explicit config allows direct policy activation without four-eyes T3 approval. */
  async governanceStatus(): Promise<PolicyGovernanceStatus> {
    const activeAdminCount = await countActiveAdmins(this.#pool);
    const directActivationForced = this.#directActivate;
    return {
      activeAdminCount,
      directActivationForced,
      directActivationAllowed: directActivationForced || activeAdminCount <= 1,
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
    const reason = input.reason.trim();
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
