import { TRIMTAB_AGENT_ID, TRUST_RAMP, trackRecordOf, type Action, type TrackRecordWithRamp } from '@trimtab/core';
import { getAgent, listDecidedActions, listTrustRampProposals, type Pool } from '@trimtab/db';
import { evaluate, trustRampFor, withRuleFor } from '@trimtab/policy';
import type { ActionService } from './action-service.ts';
import type { PolicyChangeService } from './policy-change-service.ts';
import type { PolicyService } from './policy-service.ts';
import type { PolicySource } from './policy-source.ts';

export interface TrustRampOptions {
  /** A failed check never fails the decision that started it; it is reported here. */
  onError: (error: unknown) => void;
}

export const DEFAULT_TRUST_RAMP_OPTIONS: TrustRampOptions = {
  onError: (error) => console.error('Trust ramp error:', error),
};

const OPEN = new Set(['proposed', 'queued', 'approved', 'executing']);

/**
 * The trust ramp (ADR 0020). After each decision by a person, it looks at the agent's track record
 * for that type; once the policy's number of clean approvals in a row is reached, it proposes a
 * policy change that lets the agent's actions of that type through. A person approves that change
 * like any other (four eyes, ADR 0019); Trimtab never loosens the policy on its own.
 */
export class TrustRampService {
  readonly #pool: Pool;
  readonly #policy: PolicySource;
  readonly #versions: PolicyService;
  readonly #changes: PolicyChangeService;
  readonly #actions: ActionService;
  readonly #options: TrustRampOptions;
  /** Checks run one at a time in this process, so two approvals don't propose the same change twice. */
  #queue: Promise<void> = Promise.resolve();

  constructor(
    pool: Pool,
    policy: PolicySource,
    versions: PolicyService,
    changes: PolicyChangeService,
    actions: ActionService,
    options: TrustRampOptions = DEFAULT_TRUST_RAMP_OPTIONS,
  ) {
    this.#pool = pool;
    this.#policy = policy;
    this.#versions = versions;
    this.#changes = changes;
    this.#actions = actions;
    this.#options = options;
  }

  /** The agent's track record per action type, with where the trust ramp stands for each. */
  async trackRecords(agentId: string): Promise<TrackRecordWithRamp[]> {
    await getAgent(this.#pool, agentId);
    const [decided, proposals, policy] = await Promise.all([
      listDecidedActions(this.#pool, agentId),
      listTrustRampProposals(this.#pool, agentId),
      this.#policy.current(),
    ]);
    const types = [...new Set(decided.map((action) => action.type))].sort();
    return types.map((type) => {
      const ofType = proposals.filter((proposal) => proposal.payload.trustRamp && (proposal.payload.trustRamp as { type?: unknown }).type === type);
      return {
        ...trackRecordOf(agentId, type, decided, resetAt(ofType)),
        ramp: { after: trustRampFor(policy, type)?.after ?? null, proposal: ofType[0] ?? null },
      };
    });
  }

  /** Called after a person decided an action; runs the check in turn and never throws. */
  decided(action: Action): Promise<void> {
    const next = this.#queue.then(() => this.#check(action)).catch(this.#options.onError);
    this.#queue = next;
    return next;
  }

  async #check(action: Action): Promise<void> {
    if (action.status !== 'approved' || action.decision?.by.type !== 'human' || action.amendment) return;
    if (action.agentId === TRIMTAB_AGENT_ID) return;
    const policy = await this.#policy.current();
    const ramp = trustRampFor(policy, action.type);
    if (!ramp) return;
    // Only what a rule sends to a person can earn trust, and never a critical action.
    const rating = evaluate(policy, { type: action.type, agentId: action.agentId, reversible: this.#actions.reversible(action.type) });
    if (rating.decision !== 'queue' || rating.limitedBy !== null || rating.tier === 'T3') return;

    const proposals = await listTrustRampProposals(this.#pool, action.agentId, action.type);
    if (proposals.some((proposal) => OPEN.has(proposal.status))) return;
    const record = trackRecordOf(action.agentId, action.type, await listDecidedActions(this.#pool, action.agentId, action.type), resetAt(proposals));
    if (record.streak.count < ramp.after) return;

    const active = await this.#versions.active();
    if (!active) return;
    const evidence = record.streak.actionIds.slice(0, ramp.after);
    const reason =
      `Trust ramp: a person approved ${ramp.after} of ${action.agentId}'s ${action.type} in a row without changing them, ` +
      `and none was undone or part of an incident. ${ramp.reason}`;
    const source = withRuleFor(active.source, policy, {
      match: action.type,
      agent: action.agentId,
      tier: rating.tier,
      decision: 'allow',
      reason,
    });
    await this.#changes.propose({
      source,
      summary: `Let ${action.agentId}'s ${action.type} run without approval: approved unchanged ${ramp.after} times in a row.`,
      by: TRUST_RAMP,
      trustRamp: { agent: action.agentId, type: action.type, evidence },
    });
  }
}

/**
 * When the last proposal for this agent and type was turned down (rejected, or failed because the
 * policy had moved on): the streak starts again after that. Null if none was.
 */
function resetAt(proposalsNewestFirst: Action[]): string | null {
  const refused = proposalsNewestFirst.find((proposal) => proposal.status === 'rejected' || proposal.status === 'failed');
  return refused ? (refused.decision?.at ?? refused.updatedAt) : null;
}
