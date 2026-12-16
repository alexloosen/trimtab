import {
  PermissionError, scanPayloadForGuardrails, ValidationError,
  type Action, type Actor, type Case, type CaseArtifact, type CaseSummary, type CockpitOverview,
  type CaseHistory, type ChangeStepControl, type ExternalRun, type ExternalRunReport, type ExternalRunSummary, type JsonObject,
  type StepClaimRequest, type StepSelection,
} from '@trimtab/core';
import {
  changeStepControl,
  claimExternalStep,
  confirmStopped,
  deleteCase,
  getCase,
  listActionsForCase,
  listCaseArtifacts,
  listCaseHistory,
  listCases,
  listExternalRuns,
  listStepControls,
  openCase,
  readCockpitOverview,
  recordExternalRun,
  restartCase,
  selectExternalStep,
  stepOutlook,
  updateCaseLink,
  type DeleteCaseOptions,
  type DeleteCaseResult,
  type OpenedCase,
  type Pool,
  type RestartCaseResult,
} from '@trimtab/db';
import type { AuthenticatedAgent } from './agent-service.ts';
import type { AgentRunService } from './agent-run-service.ts';
import type { ExecutionService } from './execution-service.ts';
import type { ActionService } from './action-service.ts';
import { externalSummary } from './external-summary.ts';
import { requireSafeFields, requireSafeLink } from './data-boundary.ts';
import type { ProjectAccess } from './project-access.ts';

function checkExternalLabels(payload: JsonObject) {
  // Redacting an execution or step key could combine unrelated work.
  if (scanPayloadForGuardrails({ target: {}, payload }).length) {
    throw new ValidationError('External run identifiers and labels must not contain credentials or personal data');
  }
}

export interface OpenCaseCommand {
  repository?: string;
  title: string;
  source?: string | null;
  /** Finds the case again: a second call with the same reference returns the first call's case. */
  externalRef?: string | null;
  url?: string | null;
  /** Optional initial task brief or issue body stored as the case's opening message. */
  description?: string | null;
  authorName?: string | null;
  briefMessageId?: string | null;
  briefSentAt?: Date | null;
  openedBy: Actor;
}

/** Use cases around cases: the customer requests that actions and decisions belong to. */
export class CaseService {
  readonly #pool: Pool;
  readonly #n8nOrigin?: string;
  readonly #releaseRepo?: string;
  readonly #projects?: ProjectAccess;
  readonly #runs?: Pick<AgentRunService, 'runnerState'>;
  readonly #executor?: Pick<ExecutionService, 'configuredExecutor'>;
  readonly #actions?: Pick<ActionService, 'queue'>;

  constructor(pool: Pool, n8nOrigin?: string, releaseRepo?: string, projects?: ProjectAccess,
    runs?: Pick<AgentRunService, 'runnerState'>, executor?: Pick<ExecutionService, 'configuredExecutor'>,
    actions?: Pick<ActionService, 'queue'>) {
    this.#pool = pool;
    this.#n8nOrigin = n8nOrigin;
    this.#releaseRepo = releaseRepo;
    this.#projects = projects;
    this.#runs = runs;
    this.#executor = executor;
    this.#actions = actions;
  }

  /** Opens a case, or returns the one with the same external reference (`created: false`). */
  async open(command: OpenCaseCommand): Promise<OpenedCase> {
    const repository = await this.#projects?.forNewCase(command.openedBy, command.repository);
    requireSafeFields(command.externalRef, command.source, command.briefMessageId, repository);
    requireSafeLink(command.url, !!this.#projects?.restricted);
    return openCase(this.#pool, { ...command, repository });
  }

  get(id: string): Promise<Case> {
    return getCase(this.#pool, id);
  }

  /** Most recently active first, with action counts. */
  async list(repositories?: readonly string[]): Promise<CaseSummary[]> {
    const cases = await listCases(this.#pool, 100, this.#releaseRepo, repositories);
    const queue = cases.some(item => item.queuedCount) && await this.#actions?.queue(repositories);
    for (const item of cases) {
      if (queue && item.queuedCount) {
        const pending = queue.filter(action => action.caseId === item.id);
        const ready = pending.filter(action => !action.decisionHold);
        const holds = pending.flatMap(action => action.decisionHold ?? []);
        item.queuedCount = ready.length;
        if (item.attention) item.attention.nextDecisionId = ready[0]?.id ?? null;
        if (holds.length) item.decisionHolds = holds;
      }
      this.#linkExecutions(item.externalRuns);
      if (item.latestRun?.status === 'running' && this.#runs) {
        item.latestRun.runnerState = this.#runs.runnerState(item.latestRun.id);
      }
    }
    return cases;
  }

  /** Throws NotFoundError for an unknown case instead of returning an empty list. */
  async actionsOf(id: string): Promise<Action[]> {
    await getCase(this.#pool, id);
    const actions = await listActionsForCase(this.#pool, id);
    if (this.#executor) {
      for (const action of actions) action.configuredExecutor = this.#executor.configuredExecutor(action.type);
    }
    return actions;
  }

  async history(id: string): Promise<CaseHistory> {
    await getCase(this.#pool, id);
    const [events, steps, outlook] = await Promise.all([
      listCaseHistory(this.#pool, id), listStepControls(this.#pool, id), stepOutlook(this.#pool, id),
    ]);
    for (const event of events) {
      if (event.kind !== 'external_run.reported') continue;
      const link = this.#executionUrl(event.executionId, event.workflowId);
      if (link) event.executionUrl = link;
    }
    return { events, steps, outlook };
  }

  changeStepControl(id: string, command: ChangeStepControl, by: Actor) {
    const reason = command.reason.trim();
    if (!reason) throw new ValidationError('Give a reason for changing this step.');
    requireSafeFields(reason);
    return changeStepControl(this.#pool, id, { ...command, reason }, by);
  }

  async externalRuns(id: string): Promise<ExternalRun[]> {
    await getCase(this.#pool, id);
    const runs = await listExternalRuns(this.#pool, id);
    this.#linkExecutions(runs);
    return runs;
  }

  #executionUrl(id: string | null, workflow?: string | null) {
    const execution = id && /^n8n:(\d+)$/.exec(id);
    if (this.#n8nOrigin && execution && workflow && /^[A-Za-z0-9_-]+$/.test(workflow)) {
      return new URL(`/workflow/${workflow}/executions/${execution[1]}`, this.#n8nOrigin).href;
    }
    return undefined;
  }

  #linkExecutions(runs: ExternalRunSummary[]) {
    for (const run of runs) {
      const link = this.#executionUrl(run.executionId, run.details?.workflowId);
      if (link) run.executionUrl = link;
    }
  }

  externalCapabilities(caller: AuthenticatedAgent) {
    if (caller.run) throw new PermissionError('External reports require a registered agent token');
    return { version: 2, reporterId: caller.agent.id, stepClaims: 1, workerCommands: 1, proposalKeys: 1 };
  }

  confirmStopped(caseId: string, id: string, sequence: number, evidence: string, by: Actor) {
    const note = externalSummary(evidence);
    if (note.length < 12 || note === '[redacted]') throw new ValidationError('Describe the source checks without sensitive data');
    return confirmStopped(this.#pool, caseId, id, sequence, note, by);
  }

  async selectStep(request: StepSelection, caller: AuthenticatedAgent) {
    const { reporterId } = this.externalCapabilities(caller);
    if (request.step.startsWith('workflow.')) throw new PermissionError('Use the guided workflow to claim this step.');
    checkExternalLabels(request);
    const refs = request.candidates.map(item => item.externalRef);
    if (new Set(refs).size !== refs.length || refs.some(ref => !ref.trim() || ref.trim() !== ref)) {
      throw new ValidationError('Supply distinct ticket references without surrounding spaces.');
    }
    const repository = await this.#projects?.forNewCase({ type: 'agent', id: reporterId });
    const selected = await selectExternalStep(this.#pool, reporterId, request, repository);
    return { selected, reporterId };
  }

  claimExternalStep(id: string, request: StepClaimRequest, caller: AuthenticatedAgent) {
    const { reporterId } = this.externalCapabilities(caller);
    if (request.step.startsWith('workflow.')) throw new PermissionError('Use the guided workflow to claim this step.');
    checkExternalLabels({ ...request });
    const lockLabel = request.controls?.lockLabel;
    if (lockLabel && (!request.source?.excludedLabels.includes(lockLabel) || request.source.requiredLabel === lockLabel)) {
      throw new ValidationError('A versioned lock must be a blocking label in this step’s selection rule.');
    }
    return claimExternalStep(this.#pool, id, reporterId, request);
  }

  reportExternalRun(id: string, report: ExternalRunReport, caller: AuthenticatedAgent) {
    const { reporterId } = this.externalCapabilities(caller);
    if (report.status === 'skipped') {
      if (!report.skipReason || report.reportedAgent) throw new ValidationError('A skip needs a reason and no reported agent');
    } else if (report.skipReason !== undefined) {
      throw new ValidationError('Only skipped work can have a skip reason');
    }
    if (report.details?.summary) {
      report = { ...report, details: { ...report.details, summary: externalSummary(report.details.summary) } };
    }
    checkExternalLabels({ ...report });
    return recordExternalRun(this.#pool, id, reporterId, report);
  }

  /** Operational overview for the Cockpit home view. */
  async cockpit(dailyBudgetUsd: number | null): Promise<CockpitOverview> {
    const overview = await readCockpitOverview(this.#pool, dailyBudgetUsd);
    if (overview.queuedActionsCount && this.#actions) {
      const ready = (await this.#actions.queue()).filter(action => !action.decisionHold);
      overview.queuedActionsCount = ready.length;
      overview.queuedT3Count = ready.filter(action => action.riskTier === 'T3').length;
    }
    return overview;
  }

  /** Resets a case's workflow state for an admin restart, keeping its brief and audit trail. */
  restart(id: string, by: Actor, options: { clearQueued?: boolean } = {}): Promise<RestartCaseResult> {
    return restartCase(this.#pool, id, by, options);
  }

  /** Deletes a case and its operational rows while leaving the append-only audit log intact. */
  async delete(id: string, by: Actor, options?: DeleteCaseOptions): Promise<DeleteCaseResult> {
    if (options?.forceReason !== undefined) {
      const reason = options.forceReason.trim();
      if (!reason) throw new ValidationError('Give a reason for force-deleting a claimed case.');
      requireSafeFields(reason);
      return deleteCase(this.#pool, id, by, { forceReason: reason });
    }
    return deleteCase(this.#pool, id, by);
  }

  /** Structured external ticket and Git artifacts linked to a case. */
  artifacts(id: string): Promise<CaseArtifact[]> {
    return listCaseArtifacts(this.#pool, id);
  }

  /** Attaches or updates a case's external ticket reference / URL (e.g. ClickUp or GitHub issue). */
  updateLink(id: string, input: { externalRef?: string | null; url?: string | null }, by: Actor): Promise<Case> {
    requireSafeFields(input.externalRef);
    requireSafeLink(input.url, !!this.#projects?.restricted);
    return updateCaseLink(this.#pool, id, input, by);
  }
}
