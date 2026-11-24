import { ConflictError, PIPELINE, type Actor, type AuditEntry, type CasePipeline } from '@trimtab/core';
import {
  advancePipeline,
  countRunsOfCase,
  getCasePipeline,
  getSwitches,
  HALTED,
  PIPELINE_PAUSED,
  listPendingTriggers,
  markTriggerStarted,
  setCasePipelinePaused,
  skipTrigger,
  type FiredRule,
  type Pool,
} from '@trimtab/db';
import { rulesFor, type Pipeline } from '@trimtab/pipeline';
import type { AgentRunService } from './agent-run-service.ts';
import { pipelineEventOf } from './pipeline-events.ts';

export interface PipelineOptions {
  /** The pipeline to follow; null turns the engine off. */
  pipeline: Pipeline | null;
  pollMs: number;
  onError: (error: unknown) => void;
}

export const DEFAULT_PIPELINE_OPTIONS: PipelineOptions = {
  pipeline: null,
  pollMs: 2000,
  onError: (error) => console.error('Pipeline error:', error),
};

/**
 * The pipeline engine (ADR 0012): reads what happened on cases from the audit log, fires the rules
 * that match, and starts the runs they name, one at a time per case. It keeps no state in memory:
 * the cursor and the triggers are in the database, so a restart continues where it stopped.
 */
export class PipelineService {
  readonly #pool: Pool;
  readonly #runs: AgentRunService;
  readonly #options: PipelineOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #working: Promise<void> | undefined;

  constructor(pool: Pool, runs: AgentRunService, options: PipelineOptions = DEFAULT_PIPELINE_OPTIONS) {
    this.#pool = pool;
    this.#runs = runs;
    this.#options = options;
  }

  get pipeline(): Pipeline | null {
    return this.#options.pipeline;
  }

  /** Whether the engine starts runs: it needs a pipeline and the runner. */
  get enabled(): boolean {
    return this.#options.pipeline !== null && this.#runs.enabled;
  }

  /** Throws NotFoundError for an unknown case. */
  ofCase(caseId: string): Promise<CasePipeline> {
    return getCasePipeline(this.#pool, caseId);
  }

  /** Pauses a case's pipeline: its waiting triggers are dropped and no new runs start. Runs in progress continue. */
  async pause(caseId: string, by: Actor): Promise<CasePipeline> {
    await setCasePipelinePaused(this.#pool, caseId, true, by);
    return this.ofCase(caseId);
  }

  /** Resumes a case's pipeline for what happens from now on. */
  async resume(caseId: string, by: Actor): Promise<CasePipeline> {
    await setCasePipelinePaused(this.#pool, caseId, false, by);
    return this.ofCase(caseId);
  }

  /** Reads all new events, then starts the runs that can start. */
  async runOnce(): Promise<void> {
    const { pipeline } = this.#options;
    if (!pipeline || !this.enabled) return;
    while ((await advancePipeline(this.#pool, pipeline.id, (entries) => this.#fire(pipeline, entries))) > 0) {
      // Keep reading until the cursor has caught up with the log.
    }
    await this.#dispatch(pipeline);
  }

  /** Polls now and then every `pollMs`; a pass never overlaps the previous one. */
  start(): void {
    if (this.#timer || !this.enabled) return;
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

  async #fire(pipeline: Pipeline, entries: AuditEntry[]): Promise<FiredRule[]> {
    const fired: FiredRule[] = [];
    for (const entry of entries) {
      const event = await pipelineEventOf(this.#pool, entry);
      if (!event) continue;
      for (const rule of rulesFor(pipeline, event)) {
        fired.push({
          caseId: event.caseId,
          pipelineVersion: pipeline.version,
          rule: rule.name,
          stage: rule.stage,
          agentId: rule.run,
          task: rule.task,
          event: event.name,
          eventSeq: event.seq,
        });
      }
    }
    return fired;
  }

  async #dispatch(pipeline: Pipeline): Promise<void> {
    // A case whose earlier trigger is still waiting keeps its later ones waiting too, in order.
    const waiting = new Set<string>();
    const switches = await getSwitches(this.#pool);
    // Kill switches (ADR 0014): what waits is dropped, not replayed after resuming.
    const stopped = switches.halt ? HALTED : switches.pipeline ? PIPELINE_PAUSED : null;
    for (const trigger of await listPendingTriggers(this.#pool)) {
      if (stopped) {
        await skipTrigger(this.#pool, trigger.id, stopped);
        continue;
      }
      if (waiting.has(trigger.caseId)) continue;
      const runs = await countRunsOfCase(this.#pool, trigger.caseId);
      if (runs >= pipeline.maxRunsPerCase) {
        await skipTrigger(this.#pool, trigger.id, `The case has had ${runs} agent runs, the pipeline's limit; a person takes over`);
        continue;
      }
      try {
        const run = await this.#runs.start({
          caseId: trigger.caseId,
          agentId: trigger.agentId,
          task: trigger.task,
          by: PIPELINE,
          trigger: { pipelineVersion: trigger.pipelineVersion, rule: trigger.rule },
        });
        await markTriggerStarted(this.#pool, trigger.id, run.id);
      } catch (error) {
        if (error instanceof ConflictError) {
          // The case has a run in progress; this trigger starts after it.
          waiting.add(trigger.caseId);
          continue;
        }
        await skipTrigger(this.#pool, trigger.id, error instanceof Error ? error.message : String(error));
      }
    }
  }
}
