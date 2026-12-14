import { redactSensitiveText, ValidationError, type Actor, type Agent, type Switches } from '@trimtab/core';
import { getSwitches, setAgentStatus, setSwitch, type Pool } from '@trimtab/db';
import type { AgentRunService } from './agent-run-service.ts';

const MAX_REASON_LENGTH = 500;

function requireReason(reason: string): string {
  const trimmed = reason.trim();
  if (trimmed === '') throw new ValidationError('Say why: a kill switch needs a reason, for the audit log and for whoever comes next');
  if (trimmed.length > MAX_REASON_LENGTH) throw new ValidationError(`A reason has at most ${MAX_REASON_LENGTH} characters`);
  return redactSensitiveText(trimmed);
}

/**
 * The kill switches (ADR 0014): pausing an agent, pausing the pipeline, halting everything. Each one
 * stops what is in progress in its scope at once; the stores and the executor then keep it stopped.
 */
export class SwitchService {
  readonly #pool: Pool;
  readonly #runs: AgentRunService;

  constructor(pool: Pool, runs: AgentRunService) {
    this.#pool = pool;
    this.#runs = runs;
  }

  state(): Promise<Switches> {
    return getSwitches(this.#pool);
  }

  /** Refuses the agent's tokens, stops its runs and holds its approved actions until it is resumed. */
  async pauseAgent(id: string, reason: string, by: Actor): Promise<Agent> {
    const why = requireReason(reason);
    const agent = await setAgentStatus(this.#pool, id, 'paused', by, why);
    await this.#runs.stopRuns(id, by, `Agent ${id} was paused by ${by.id}: ${why}`);
    return agent;
  }

  /** Its held actions execute from now on; stopped runs stay stopped. */
  resumeAgent(id: string, by: Actor): Promise<Agent> {
    return setAgentStatus(this.#pool, id, 'active', by);
  }

  /** The pipeline starts no runs; rules that fire meanwhile are recorded as skipped. */
  async pausePipeline(reason: string, by: Actor): Promise<Switches> {
    await setSwitch(this.#pool, 'pipeline', true, by, requireReason(reason));
    return this.state();
  }

  async resumePipeline(by: Actor): Promise<Switches> {
    await setSwitch(this.#pool, 'pipeline', false, by, null);
    return this.state();
  }

  /**
   * Stops everything: every run ends, nothing starts or executes, and what the policy would allow
   * waits for a person. Agents can still read, and proposals are still recorded.
   */
  async halt(reason: string, by: Actor): Promise<Switches> {
    const why = requireReason(reason);
    await setSwitch(this.#pool, 'halt', true, by, why);
    await this.#runs.stopRuns(null, by, `Trimtab was halted by ${by.id}: ${why}`);
    return this.state();
  }

  /** Lifts the halt. Nothing is replayed: the inbox shows what waits. */
  async resume(by: Actor): Promise<Switches> {
    await setSwitch(this.#pool, 'halt', false, by, null);
    return this.state();
  }
}
