import type { PolicyVersionWithSource } from '@trimtab/core';
import { activePolicyForDecision, activePolicySeq, activePolicyVersion, type Pool, type PoolClient } from '@trimtab/db';
import { parsePolicy, type Policy } from '@trimtab/policy';

/**
 * Where services get the policy from (ADR 0018). The policy can change while the server runs, so
 * services ask for it whenever they need it instead of keeping one.
 */
export interface PolicySource {
  /** The active policy, for everything that isn't a decision recorded with its version. */
  current(): Promise<Policy>;
  /**
   * The active policy inside a proposal's transaction. It stays the active one until that
   * transaction ends, so the decision is recorded under the version that made it.
   */
  forDecision(client: PoolClient): Promise<Policy>;
}

/** The policy activated in the database: the newest of its versions. Parsed once per version. */
export class StoredPolicy implements PolicySource {
  readonly #pool: Pool;
  #cached: { seq: number; policy: Policy } | undefined;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async current(): Promise<Policy> {
    // One indexed lookup tells whether the cached version is still the active one.
    const cached = this.#cached;
    if (cached && cached.seq === (await activePolicySeq(this.#pool))) return cached.policy;
    return this.#parsed(await activePolicyVersion(this.#pool));
  }

  async forDecision(client: PoolClient): Promise<Policy> {
    return this.#parsed(await activePolicyForDecision(client));
  }

  #parsed(stored: PolicyVersionWithSource | null): Policy {
    if (!stored) throw new Error('No policy is active. The server activates its policy file on first start; see docs/decisions/0018-policy-versions-in-the-database.md');
    const cached = this.#cached;
    if (cached && cached.seq === stored.seq) return cached.policy;
    const policy = parsePolicy(stored.source);
    this.#cached = { seq: stored.seq, policy };
    return policy;
  }
}
