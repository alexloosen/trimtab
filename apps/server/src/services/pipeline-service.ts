import { ConflictError, ValidationError, PIPELINE, type Actor, type AuditEntry, type CasePipeline, type PipelineTrigger } from '@trimtab/core';
import {
  activeContextPacksForRepo,
  advancePipeline,
  listAgents,
  countRunsOfCase,
  getCasePipeline,
  getSwitches,
  HALTED,
  PIPELINE_PAUSED,
  existingMerge,
  findPullRequestByNumber,
  listPendingTriggers,
  markTriggerProposed,
  markTriggerStarted,
  openIncident,
  pipelineSpendUsd,
  setCasePipelinePaused,
  skipTrigger,
  type FiredRule,
  type Pool,
} from '@trimtab/db';
import { PIPELINE_EVENTS, isPipelineEventName, rulesFor, type Pipeline } from '@trimtab/pipeline';
import type { ActionService } from './action-service.ts';
import type { AgentRunService } from './agent-run-service.ts';
import type { SwitchService } from './switch-service.ts';
import { pipelineEventOf } from './pipeline-events.ts';

export interface PipelineOptions {
  allowSimulated?: boolean;
  separateRelease?: boolean;
  /** The pipeline to follow; null turns the engine off. */
  pipeline: Pipeline | null;
  pollMs: number;
  /** Optional pre-flight check before launching a rule's agent (e.g. missing policy grant). */
  checkRuleGrant?: (agentId: string, rule: string, event: string) => Promise<string | null>;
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
  readonly #switches: SwitchService;
  readonly #options: PipelineOptions;
  readonly #actions: ActionService | null;
  #timer: ReturnType<typeof setInterval> | undefined;
  #working: Promise<void> | undefined;
  #kickedWhileWorking = false;

  constructor(
    pool: Pool,
    runs: AgentRunService,
    switches: SwitchService,
    options: PipelineOptions = DEFAULT_PIPELINE_OPTIONS,
    actions: ActionService | null = null,
  ) {
    this.#pool = pool;
    this.#runs = runs;
    this.#switches = switches;
    this.#options = options;
    this.#actions = actions;
  }

  get pipeline(): Pipeline | null {
    return this.#options.pipeline;
  }

  /** Match an example against the loaded pipeline without touching cursors or registering roles. */
  async preview(name: string, attributes: Record<string, string | boolean>, repo?: string) {
    if (!isPipelineEventName(name)) throw new ValidationError('Unknown pipeline event');
    const fields: Record<string, string> = PIPELINE_EVENTS[name];
    for (const [key, value] of Object.entries(attributes)) {
      if (!Object.hasOwn(fields, key) || typeof value !== fields[key]) throw new ValidationError('Invalid event condition ' + key);
    }
    if (!this.pipeline) return [];
    const rules = rulesFor(this.pipeline, { name, attributes, caseId: '', seq: 0 });
    const packs = await activeContextPacksForRepo(this.#pool, repo ?? null);
    const agents = await listAgents(this.#pool);
    return rules.map(rule => {
      const agent = rule.run ?? rule.propose?.agent;
      const role = this.#runs.roles().find(candidate => candidate.id === agent);
      const paused = agents.some(candidate => candidate.id === agent && candidate.status !== 'active');
      return {
        rule: rule.name, agent, action: rule.propose?.type,
        disabled: paused || (!!rule.run && (!role || !this.#runs.enabled)),
        context: rule.run ? packs.filter(pack => !pack.repo || role?.workspace)
          .map(({ name, version, sha256 }) => ({ name, version, sha256 })) : [],
      };
    });
  }

  /** Whether the engine starts runs or proposes actions: active when a pipeline is configured and the runner (or action service) is available. */
  get enabled(): boolean {
    return this.#options.pipeline !== null && (this.#runs.enabled || this.#actions !== null);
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

  /** Polls now and then every `pollMs`, plus immediately whenever `kick()` is called. */
  start(): void {
    if (this.#timer || !this.enabled) return;
    this.#timer = setInterval(() => this.kick(), this.#options.pollMs);
    this.kick();
  }

  /** Triggers an immediate pipeline pass without overlapping one already in progress. */
  kick(): void {
    if (!this.#timer || !this.enabled) return;
    if (this.#working) {
      this.#kickedWhileWorking = true;
      return;
    }
    this.#working = (async () => {
      try {
        do {
          this.#kickedWhileWorking = false;
          await this.runOnce();
        } while (this.#kickedWhileWorking);
      } catch (error) {
        this.#options.onError(error);
      } finally {
        this.#working = undefined;
      }
    })();
  }

  /**
   * Whether Trimtab's pipeline and managed implementer can immediately revise this PR on a human
   * change request instead of waiting on an external workflow's callback and polling loop.
   */
  async canHandleRevision(caseId: string, pull: { repo: string; head: string }): Promise<boolean> {
    const pipeline = this.#options.pipeline;
    if (!pipeline || !this.enabled || !this.#runs.enabled) return false;
    const switches = await getSwitches(this.#pool);
    if (switches.halt || switches.pipeline) return false;
    const casePipe = await getCasePipeline(this.#pool, caseId).catch(() => null);
    if (casePipe?.paused) return false;
    const matched = rulesFor(pipeline, {
      name: 'pr.reviewed',
      caseId,
      seq: 0,
      attributes: { repo: pull.repo, verdict: 'changes_requested' },
    });
    if (!matched.some((rule) => rule.run === 'implementer')) return false;
    return this.#runs.canRevisePull({ caseId, repo: pull.repo, head: pull.head });
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#working;
  }

  async #fire(pipeline: Pipeline, entries: AuditEntry[]): Promise<FiredRule[]> {
    const fired: FiredRule[] = [];
    for (const entry of entries) {
      const event = await pipelineEventOf(this.#pool, entry, this.#options.allowSimulated);
      if (!event || (event.name === 'pr.merged' && this.#options.separateRelease)) continue;
      const { repo, number, headSha, base } = entry.payload;
      const reviewedPull = typeof repo === 'string' && typeof number === 'number' &&
        typeof headSha === 'string' && typeof base === 'string' ? { repo, pr: number, headSha, base } : undefined;
      for (const rule of rulesFor(pipeline, event)) {
        if (rule.propose) {
          fired.push({
            caseId: event.caseId,
            pipelineVersion: pipeline.version,
            rule: rule.name,
            stage: rule.stage,
            agentId: rule.propose.agent,
            task: rule.propose.reason,
            event: event.name,
            eventSeq: event.seq,
            proposeType: rule.propose.type,
            reviewedPull: event.name === 'pr.reviewed' ? reviewedPull : undefined,
          });
        } else if (rule.run && rule.task) {
          fired.push({
            caseId: event.caseId,
            pipelineVersion: pipeline.version,
            rule: rule.name,
            stage: rule.stage,
            agentId: rule.run,
            task: rule.task,
            event: event.name,
            eventSeq: event.seq,
            reviewedPull: event.name.startsWith('pr.') ? reviewedPull : undefined,
          });
        }
      }
    }
    return fired;
  }

  /**
   * Pauses the pipeline when its runs have spent its daily budget (ADR 0016), with an incident for a
   * person to decide what next. Returns the reason its triggers are skipped, or null to go on.
   */
  async #stopIfOverBudget(pipeline: Pipeline): Promise<string | null> {
    if (pipeline.maxUsdPerDay === null) return null;
    const spent = await pipelineSpendUsd(this.#pool, 24 * 60);
    if (spent < pipeline.maxUsdPerDay) return null;
    const detail = `The pipeline's runs cost ${spent.toFixed(2)} USD within a day; its limit is ${pipeline.maxUsdPerDay} USD.`;
    try {
      await this.#switches.pausePipeline(`Budget exhausted: ${detail}`, PIPELINE);
    } catch (error) {
      // Paused by someone else in the meantime.
      if (!(error instanceof ConflictError)) throw error;
      return PIPELINE_PAUSED;
    }
    await openIncident(this.#pool, {
      title: 'The pipeline spent its daily budget',
      summary: `${detail} Raise maxUsdPerDay in ${pipeline.id} or wait, then resume the pipeline.`,
      trigger: { kind: 'budget', rule: 'maxUsdPerDay' },
      agentId: null,
      switch: { kind: 'pipeline' },
      links: [],
      by: PIPELINE,
    });
    return PIPELINE_PAUSED;
  }

  async #dispatch(pipeline: Pipeline): Promise<void> {
    // A case whose earlier trigger is still waiting keeps its later ones waiting too, in order.
    const waiting = new Set<string>();
    const switches = await getSwitches(this.#pool);
    // Kill switches (ADR 0014): what waits is dropped, not replayed after resuming.
    const stopped = switches.halt ? HALTED : switches.pipeline ? PIPELINE_PAUSED : await this.#stopIfOverBudget(pipeline);
    for (const trigger of await listPendingTriggers(this.#pool)) {
      if (stopped) {
        await skipTrigger(this.#pool, trigger.id, stopped);
        continue;
      }
      if (trigger.proposeType) {
        await this.#dispatchProposal(pipeline, trigger);
        continue;
      }
      if (waiting.has(trigger.caseId)) continue;
      const runs = await countRunsOfCase(this.#pool, trigger.caseId);
      if (runs >= pipeline.maxRunsPerCase) {
        await skipTrigger(this.#pool, trigger.id, `The case has had ${runs} agent runs, the pipeline's limit; a person takes over`);
        continue;
      }
      const grantBlocker = await this.#options.checkRuleGrant?.(trigger.agentId, trigger.rule, trigger.event);
      if (grantBlocker) {
        await skipTrigger(this.#pool, trigger.id, grantBlocker);
        continue;
      }
      try {
        const run = await this.#runs.start({
          caseId: trigger.caseId,
          agentId: trigger.agentId,
          task: trigger.task,
          pull: ['pr.opened', 'pr.updated', 'pr.reviewed', 'pr.commented'].includes(trigger.event)
            ? trigger.reviewedPull ?? null : undefined,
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

  /**
   * Deterministically proposes a governed action for a `propose:` pipeline rule without spawning a
   * relay LLM run (e.g. queuing `pr.merge` for human approval after automated review approves).
   */
  async #dispatchProposal(pipeline: Pipeline, trigger: PipelineTrigger): Promise<void> {
    if (!this.#actions) {
      await skipTrigger(this.#pool, trigger.id, 'Action service is unavailable for deterministic pipeline proposals');
      return;
    }
    if (trigger.proposeType !== 'pr.merge') {
      await skipTrigger(this.#pool, trigger.id, `Unsupported deterministic proposal type ${trigger.proposeType}`);
      return;
    }
    try {
      const target = trigger.reviewedPull;
      if (!target) {
        await skipTrigger(this.#pool, trigger.id, 'Review lacks an exact PR, base or commit. Request a fresh review.');
        return;
      }
      const existing = await existingMerge(this.#pool, trigger.id, trigger.caseId, target);
      if (existing) {
        await markTriggerProposed(this.#pool, trigger.id, existing);
        return;
      }
      const openPull = await findPullRequestByNumber(this.#pool, target.repo, target.pr);
      if (!openPull || openPull.caseId !== trigger.caseId || openPull.state !== 'open' || openPull.mergeConfirmed) {
        await skipTrigger(this.#pool, trigger.id, 'The reviewed pull request is missing, closed or belongs to another case.');
        return;
      }
      if (openPull.changesRequested || openPull.base !== target.base || openPull.headSha !== target.headSha ||
          openPull.reviewedHeadSha !== target.headSha || openPull.reviewStatus !== 'approved') {
        await skipTrigger(this.#pool, trigger.id, 'The reviewed revision is no longer approved. Request a fresh review.');
        return;
      }
      const rule = pipeline.rules.find((candidate) => candidate.name === trigger.rule);
      const method = rule?.propose?.method;
      const reason = openPull.reviewSummary
        ? `${trigger.task} (${openPull.reviewSummary})`
        : trigger.task;
      const action = await this.#actions.propose({
        caseId: trigger.caseId,
        agentId: trigger.agentId,
        type: 'pr.merge',
        target,
        proposalTriggerId: trigger.id,
        payload: method ? { method } : {},
        reason: reason.slice(0, 2000),
      });
      await markTriggerProposed(this.#pool, trigger.id, action.id);
    } catch (error) {
      await skipTrigger(this.#pool, trigger.id, error instanceof Error ? error.message : String(error));
    }
  }
}
