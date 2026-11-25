import { BREAKER, ConflictError, type Action, type AuditEntry, type IncidentSwitch } from '@trimtab/core';
import {
  findRepeats,
  getAction,
  getAgent,
  getSwitches,
  moveAuditCursor,
  openIncident,
  readAuditAfterCursor,
  recentDecidedActions,
  recentExecutions,
  recentRunCost,
  type Pool,
  type RecentAction,
} from '@trimtab/db';
import { matchesActionType, type Breaker, type Policy } from '@trimtab/policy';
import type { PolicySource } from './policy-source.ts';
import type { SwitchService } from './switch-service.ts';

export interface BreakerOptions {
  pollMs: number;
  onError: (error: unknown) => void;
}

export const DEFAULT_BREAKER_OPTIONS: BreakerOptions = {
  pollMs: 2000,
  onError: (error) => console.error('Breaker error:', error),
};

/** Why a breaker tripped: what the incident is about and a sentence for people. */
interface Evidence {
  agentId: string;
  detail: string;
  actions: { id: string; caseId: string }[];
  runs: { id: string; caseId: string }[];
}

/** The audit log's reader name for the breakers' cursor. */
const READER = 'breakers';

const typeMatches = (breaker: { match: string }) => (action: RecentAction) => matchesActionType(breaker.match, action.type);

/**
 * Circuit breakers (ADR 0015). \`repeat\` is checked inside the proposal's transaction and reported
 * here; \`rejections\`, \`failures\` and \`cost\` are checked whenever the audit log records an event
 * that could trip them. A trip flips the breaker's kill switch (ADR 0014) and opens an incident.
 * A scope that is stopped already is not tripped again, so one problem makes one incident.
 */
export class BreakerService {
  readonly #pool: Pool;
  readonly #policy: PolicySource;
  readonly #switches: SwitchService;
  readonly #options: BreakerOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #working: Promise<void> | undefined;

  constructor(pool: Pool, policy: PolicySource, switches: SwitchService, options: BreakerOptions = DEFAULT_BREAKER_OPTIONS) {
    this.#pool = pool;
    this.#policy = policy;
    this.#switches = switches;
    this.#options = options;
  }

  /** A repeat breaker held this action in its proposal's transaction. */
  async repeatTripped(name: string, action: Action): Promise<void> {
    const policy = await this.#policy.current();
    const breaker = policy.breakers.find((candidate) => candidate.name === name);
    if (breaker?.when !== 'repeat') return;
    const repeats = await findRepeats(this.#pool, action, breaker.minutes);
    await this.#trip(breaker, policy.version, {
      agentId: action.agentId,
      detail: `${action.agentId} proposed the same ${action.type} ${repeats.length} times within ${breaker.minutes} minutes.`,
      actions: repeats,
      runs: [],
    });
  }

  /** Checks every audit entry since the last pass. */
  async runOnce(): Promise<void> {
    const policy = await this.#policy.current();
    if (policy.breakers.every((breaker) => breaker.when === 'repeat')) return;
    for (;;) {
      const entries = await readAuditAfterCursor(this.#pool, READER);
      if (entries.length === 0) return;
      for (const entry of entries) {
        await this.#check(entry, policy);
        // Moved per entry: a crash re-checks at most one, and a re-check finds the scope stopped already.
        await moveAuditCursor(this.#pool, READER, entry.seq);
      }
    }
  }

  /** Polls now and then every `pollMs`; a pass never overlaps the previous one. */
  start(): void {
    if (this.#timer) return;
    const run = () => {
      if (this.#working) return;
      this.#working = this.runOnce()
        .catch(this.#options.onError)
        .finally(() => {
          this.#working = undefined;
        });
    };
    this.#timer = setInterval(run, this.#options.pollMs);
    run();
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#working;
  }

  async #check(entry: AuditEntry, policy: Policy): Promise<void> {
    const rejected = entry.eventType === 'action.rejected' || (entry.eventType === 'action.evaluated' && entry.payload.decision === 'deny');
    if ((rejected || entry.eventType === 'action.failed') && entry.subject.type === 'action') {
      const action = await getAction(this.#pool, entry.subject.id);
      for (const breaker of policy.breakers) {
        if (rejected && breaker.when === 'rejections' && matchesActionType(breaker.match, action.type)) {
          const last = (await recentDecidedActions(this.#pool, action.agentId)).filter(typeMatches(breaker)).slice(0, breaker.of);
          const rejections = last.filter((candidate) => candidate.status === 'rejected');
          if (rejections.length >= breaker.count) {
            await this.#trip(breaker, policy.version, {
              agentId: action.agentId,
              detail: `${rejections.length} of ${action.agentId}'s last ${last.length} decided actions were rejected.`,
              actions: rejections,
              runs: [],
            });
          }
        }
        if (entry.eventType === 'action.failed' && breaker.when === 'failures' && matchesActionType(breaker.match, action.type)) {
          const last = (await recentExecutions(this.#pool, action.agentId)).filter(typeMatches(breaker)).slice(0, breaker.count);
          if (last.length === breaker.count && last.every((candidate) => candidate.status === 'failed')) {
            await this.#trip(breaker, policy.version, {
              agentId: action.agentId,
              detail: `${action.agentId}'s last ${last.length} executions failed.`,
              actions: last,
              runs: [],
            });
          }
        }
      }
    }
    if (entry.eventType === 'agent.run_finished' && typeof entry.payload.agentId === 'string') {
      const agentId = entry.payload.agentId;
      for (const breaker of policy.breakers) {
        if (breaker.when !== 'cost') continue;
        const cost = await recentRunCost(this.#pool, agentId, breaker.minutes);
        if (cost.usd > breaker.usd) {
          await this.#trip(breaker, policy.version, {
            agentId,
            detail: `${agentId}'s runs cost ${cost.usd.toFixed(2)} USD within ${breaker.minutes} minutes, more than ${breaker.usd} USD.`,
            actions: [],
            runs: cost.runs,
          });
        }
      }
    }
  }

  /** Whether the breaker's scope is stopped already, by a person or an earlier trip. */
  async #stoppedAlready(breaker: Breaker, agentId: string): Promise<boolean> {
    if (breaker.pause === 'agent') return (await getAgent(this.#pool, agentId)).status !== 'active';
    const switches = await getSwitches(this.#pool);
    return breaker.pause === 'halt' ? switches.halt !== null : switches.pipeline !== null || switches.halt !== null;
  }

  /** `policyVersion`: the policy the breaker belongs to, recorded with the incident. */
  async #trip(breaker: Breaker, policyVersion: string, evidence: Evidence): Promise<void> {
    if (await this.#stoppedAlready(breaker, evidence.agentId)) return;
    const reason = `Circuit breaker ${breaker.name}: ${evidence.detail}`;
    let flipped: IncidentSwitch;
    try {
      if (breaker.pause === 'agent') {
        await this.#switches.pauseAgent(evidence.agentId, reason, BREAKER);
        flipped = { kind: 'agent', agentId: evidence.agentId };
      } else if (breaker.pause === 'pipeline') {
        await this.#switches.pausePipeline(reason, BREAKER);
        flipped = { kind: 'pipeline' };
      } else {
        await this.#switches.halt(reason, BREAKER);
        flipped = { kind: 'halt' };
      }
    } catch (error) {
      // Someone stopped it in the meantime; their incident, if any, covers it.
      if (error instanceof ConflictError) return;
      throw error;
    }
    const cases = [...new Set([...evidence.actions, ...evidence.runs].map((subject) => subject.caseId))];
    await openIncident(this.#pool, {
      title: `${breaker.reason} (${evidence.agentId})`,
      summary: evidence.detail,
      trigger: { kind: 'breaker', rule: breaker.name },
      agentId: evidence.agentId,
      switch: flipped,
      links: [
        ...cases.map((id) => ({ type: 'case' as const, id })),
        ...evidence.actions.map(({ id }) => ({ type: 'action' as const, id })),
        ...evidence.runs.map(({ id }) => ({ type: 'run' as const, id })),
      ],
      by: BREAKER,
      policyVersion,
    });
  }
}
