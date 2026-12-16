import { mkdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { GitWorkspace, WorktreeCommitResult } from '@trimtab/connectors';
import type { ProposeActionCommand } from './action-service.ts';
import type { ProjectAccess } from './project-access.ts';
import {
  caseReference,
  ConflictError,
  DEFAULT_TENANT_ID,
  isModelName,
  isRunActive,
  NotFoundError,
  PermissionError,
  publishedModelPricing,
  redactSensitiveText,
  RUNNER,
  RUNTIME_API_KEYS,
  RUNTIME_NAMES,
  ValidationError,
  type Actor,
  type AgentAssignment,
  type AgentRun,
  type AgentRuntime,
  type Case,
  type ContextPack,
  type FinishedRunStatus,
  type ModelPricing,
  type PipelineTrigger,
  type PullRequest,
  type RunOutputChunk,
  type RuntimeAccess,
  type RuntimeModelCatalog,
  type SandboxMode,
} from '@trimtab/core';
import {
  actionTypesProposedByRun,
  activeContextPacksForRepo,
  assignAgent,
  claimNextQueuedRun,
  createRun,
  ensureAgents,
  finishRun,
  getAgent,
  getAssignment,
  getCase,
  getRun,
  getSwitches,
  interruptRunningRuns,
  listAgents,
  listAssignments,
  listActiveRuns,
  listRunsOfCase,
  loadContextPackVersions,
  openPullsForWorkspace,
  recentRunCost,
  type Pool,
  type RunOutcome,
} from '@trimtab/db';
import type { CostBudget, CostPeriod } from '@trimtab/policy';
import type { AgentLauncher, LaunchResult } from '../runner/agent-launcher.ts';
import { DEFAULT_CONTAINER_SANDBOX, isolatedBundle, type ContainerSandboxSettings } from '../runner/container-sandbox.ts';
import { ModelCatalogCache, type RuntimeModelSource } from '../runner/model-catalog.ts';
import type { RoleDefinition } from '../runner/roles.ts';
import { RUN_TOKEN_PREFIX } from './agent-service.ts';
import { hashToken, newToken } from './secrets.ts';

export interface RunnerOptions {
  /** Start agent processes, one per runtime the server has (ADR 0028); none turns agent runs off. */
  launchers: readonly AgentLauncher[];
  /** Credentials and commands per runtime for live model discovery; optional in tests. */
  modelSources?: Partial<Record<AgentRuntime, RuntimeModelSource>>;
  roles: ReadonlyMap<string, RoleDefinition>;
  /** Trimtab's working copies, for roles that write code; null if GitHub isn't configured. */
  workspace: GitWorkspace | null;
  /** Repositories roles that write code may work on. */
  repos: readonly string[];
  /** Where runs get their working directories. */
  runsDir: string;
  /** Trimtab's MCP endpoint as the agent process reaches it. */
  mcpUrl: string;
  timeoutMinutes: number;
  /** How many runs may be in progress at once; further ones wait in the queue. */
  concurrency: number;
  /** Optional Docker container sandbox defaults (ADR 0036). */
  sandbox?: ({ enabled: boolean } & ContainerSandboxSettings) | null;
  onError: (error: unknown) => void;
}

export const DEFAULT_RUNNER_OPTIONS: RunnerOptions = {
  launchers: [],
  roles: new Map(),
  workspace: null,
  repos: [],
  runsDir: join(tmpdir(), 'trimtab-runs'),
  mcpUrl: 'http://127.0.0.1:4100/mcp',
  timeoutMinutes: 30,
  concurrency: 2,
  onError: (error) => console.error('Runner error:', error),
};

export interface StartRunCommand {
  caseId: string;
  agentId: string;
  task: string;
  /** For roles that write code; may be left out if only one repository is configured. */
  repo?: string;
  /** Manual selection if this case has several open PRs. */
  pr?: number;
  /** Reject a manual request if the head changed after the operator saw it. */
  headSha?: string;
  /** A pipeline PR event without revision evidence is explicitly null. */
  pull?: PipelineTrigger['reviewedPull'] | null;
  by: Actor;
  /** Set when a pipeline rule starts the run. */
  trigger?: { pipelineVersion: string; rule: string };
}

/** Why a run's process was stopped early. */
type AbortReason = 'timeout' | 'cancelled' | 'shutdown';

const STATUS_FOR_ABORT: Record<AbortReason, FinishedRunStatus> = {
  timeout: 'timed_out',
  cancelled: 'cancelled',
  shutdown: 'interrupted',
};

const MAX_TASK_LENGTH = 20_000;
const MAX_OUTPUT_CHUNKS = 400;
const OUTPUT_RETENTION_MS = 5 * 60_000;

interface RunOutputState {
  chunks: RunOutputChunk[];
  nextSeq: number;
  listeners: Set<(chunk: RunOutputChunk) => void>;
  doneListeners: Set<(status: FinishedRunStatus) => void>;
  cleanupTimer?: ReturnType<typeof setTimeout>;
}

/** What an agent works with: an admin's assignment, or else what its role file says (ADR 0028). */
export interface EffectiveAssignment {
  runtime: AgentRuntime;
  model: string | null;
  pricing: ModelPricing | null;
  /** Null where the role file decides. */
  assigned: AgentAssignment | null;
}

export interface AssignAllCommand {
  runtime: AgentRuntime;
  model: string | null;
  pricing: ModelPricing | null;
  /** 'managed' updates every managed role Trimtab launches; 'all' updates all non-system agents. */
  scope?: 'managed' | 'all';
  by: Actor;
}
export interface AssignCommand {
  agentId: string;
  runtime: AgentRuntime;
  model: string | null;
  pricing: ModelPricing | null;
  by: Actor;
}

/** Use rates for the actual runtime and model, even if a different one was assigned while queued. */
function effectivePricing(runtime: AgentRuntime, model: string | null, assigned: AgentAssignment | null) {
  const manual = assigned?.runtime === runtime && assigned.model === model ? assigned.pricing : null;
  return manual ?? publishedModelPricing(runtime, model);
}

/** Codex includes cached input in the input total. Manual two-price overrides cover all input alike. */
function costOf(usage: LaunchResult | null, pricing: ModelPricing | null): Pick<RunOutcome, 'costUsd' | 'costEstimate'> {
  if (!usage || usage.costUsd !== null || !pricing || (usage.inputTokens === null && usage.outputTokens === null)) {
    return { costUsd: usage?.costUsd ?? null };
  }
  const input = usage.inputTokens ?? 0;
  const cached = Math.max(0, Math.min(input, usage.cachedInputTokens ?? 0));
  const cachedRate = pricing.cachedInputUsdPerMTok ?? pricing.inputUsdPerMTok;
  const usd = ((input - cached) * pricing.inputUsdPerMTok + cached * cachedRate + (usage.outputTokens ?? 0) * pricing.outputUsdPerMTok) / 1_000_000;
  // numeric(12, 4) in the database.
  return { costUsd: Math.round(usd * 10_000) / 10_000, costEstimate: { pricing, cachedInputTokens: cached } };
}

const PERIOD_MINUTES: Record<Exclude<CostPeriod, 'run'>, number> = { hour: 60, day: 24 * 60 };

/** Whether a workspace role edits files (as opposed to read-only inspection roles like planner/reviewer). */
function roleWritesCode(role: RoleDefinition): boolean {
  return role.tools.length === 0 || role.tools.includes('Edit') || role.tools.includes('Write');
}

function promptFor(
  caseOfRun: Case,
  run: AgentRun,
  role: RoleDefinition,
  baseBranch: string | null,
  contextPacks: readonly ContextPack[] = [],
  useCommitTool = false,
): string {
  const lines = [
    `Trimtab case ${caseReference(caseOfRun.number)} (case id ${caseOfRun.id}): "${caseOfRun.title}"`,
    '',
    run.task,
    '',
    'Work only on this case: pass its case id to every Trimtab tool that asks for one.',
  ];
  if (contextPacks.length > 0) {
    lines.push('', '--- Shared project guidelines (follow these strictly) ---');
    for (const pack of contextPacks) {
      const scope = pack.repo ? ` for ${pack.repo}` : '';
      lines.push(`## ${pack.name} (v${pack.version}, ${pack.sha256.slice(0, 8)}${scope})`, pack.content, '');
    }
    lines.push('--- End shared project guidelines ---');
  }
  if (run.workspace) {
    const baseInfo = baseBranch ? ` (default branch: ${baseBranch})` : '';
    const pull = run.workspace.pull;
    const commitStep = useCommitTool
      ? 'Commit your changes with Trimtab’s `git_commit` tool (do not write to `.git` directly), then propose `git_push` with ' +
        `repo ${run.workspace.repo}, branch ${run.workspace.branch} and the returned commit SHA.`
      : `Commit your changes with git add and git commit, then propose git_push with repo ${run.workspace.repo}, ` +
        `branch ${run.workspace.branch} and the full SHA from git rev-parse HEAD.`;
    if (roleWritesCode(role)) {
      if (pull) {
        lines.push(
          `You are revising PR #${pull.pr} of ${run.workspace.repo} on branch ${run.workspace.branch} (base ${pull.base}, starting at ${pull.headSha}). ` +
            `Read the review feedback with case_pull_requests and inspect git diff origin/${pull.base}...HEAD. ` +
            `${commitStep} Post a concise pr_comment summarizing what you changed; do not open a second PR. Uncommitted changes are lost when the run ends.`,
        );
      } else {
        if (run.isolated) lines.push('Propose only draft PRs from the assigned case branch into the default branch.');
        lines.push(
          `Your working directory is a git worktree of ${run.workspace.repo} on branch ${run.workspace.branch}${baseInfo}. ` +
            `${commitStep} Uncommitted changes are lost when the run ends.`,
        );
      }
    } else {
      if (pull) lines.push(`Checked out PR #${pull.pr} into ${pull.base} at ${pull.headSha}. Compare against origin/${pull.base} (git diff origin/${pull.base}...HEAD) and use that exact commit for pr_review.`);
      lines.push(
        `Your working directory is a read-only git worktree of ${run.workspace.repo}${baseInfo}. ` +
          'Inspect the repository files there; do not modify files or push code.',
      );
    }
  }
  if (run.sandboxMode === 'container') {
    lines.push(
      'Use the configured model and Trimtab MCP endpoints only. ' +
        'You may run local build, lint, typecheck, and test commands against the workspace and report results to Trimtab.',
    );
  }
  lines.push(
    'Nothing leaves this machine except through the Trimtab tools. When a tool says an action waits for approval, do not repeat it.',
    'Keep every action `reason` to 1-2 concise sentences (no pasting diffs, PR bodies, or review bullets into `reason`).',
    'End with a brief 1-3 sentence summary: what you did and what is still open — do not repeat full action payloads or PR descriptions.',
  );
  return lines.join('\n');
}

/**
 * Starts agents on cases (ADR 0010): a queue of runs, each with its own token, working directory
 * and time limit. Every run ends with a recorded outcome, also when it times out, is cancelled or
 * the server stops.
 */
export class AgentRunService {
  readonly #pool: Pool;
  readonly #options: RunnerOptions;
  readonly #active = new Map<string, AbortController>();
  readonly #checkouts = new Map<string, { run: AgentRun; base: string; writable: boolean; defaultBranch: string }>();
  readonly #hostWorktrees = new Map<string, { run: AgentRun; workDir: string; author: { name: string; email: string } }>();
  readonly #inFlight = new Set<Promise<void>>();
  readonly #outputs = new Map<string, RunOutputState>();
  #stopping = false;

  readonly #costBudgets: () => Promise<readonly CostBudget[]>;
  readonly #modelCatalog: ModelCatalogCache;

  readonly #tenantId: string;
  readonly #projects?: ProjectAccess;
  /** Registers the roles as agents once per service, so they can be assigned and run on a fresh installation. */
  #rolesRegistered: Promise<void> | null = null;

  /**
   * `costBudgets` reads the active policy's cost budgets, which can change while the server runs.
   * `tenantId`: the tenant whose agents run here; their run tokens name it (ADR 0022).
   */
  constructor(
    pool: Pool,
    options: RunnerOptions = DEFAULT_RUNNER_OPTIONS,
    costBudgets: () => Promise<readonly CostBudget[]> = async () => [],
    tenantId: string = DEFAULT_TENANT_ID,
    projects?: ProjectAccess,
  ) {
    this.#projects = projects;
    this.#tenantId = tenantId;
    this.#pool = pool;
    this.#options = options;
    this.#costBudgets = costBudgets;
    this.#modelCatalog = new ModelCatalogCache(options.modelSources ?? {});
  }

  /** Live or fallback available models per runtime (cached with TTL; pass refresh=true to bypass cache). */
  models(refresh = false): Promise<Record<AgentRuntime, RuntimeModelCatalog>> {
    return this.#modelCatalog.all(refresh);
  }

  /**
   * What the agent may still spend on a run under the policy's cost budgets (ADR 0016), and the
   * tightest budget in words; null without cost budgets.
   */
  async #allowance(agentId: string): Promise<{ usd: number; limit: string; reason: string } | null> {
    let tightest: { usd: number; limit: string; reason: string } | null = null;
    for (const budget of await this.#costBudgets()) {
      const spent = budget.per === 'run' ? 0 : (await recentRunCost(this.#pool, agentId, PERIOD_MINUTES[budget.per])).usd;
      // In cents: what is left is money, not a floating-point remainder.
      const usd = Math.round((budget.usd - spent) * 100) / 100;
      const limit = budget.per === 'run' ? `${budget.usd} USD per run` : `${budget.usd} USD per ${budget.per} on runs (${spent.toFixed(2)} spent)`;
      if (!tightest || usd < tightest.usd) tightest = { usd, limit, reason: budget.reason };
    }
    return tightest;
  }

  async #assertAllowance(agentId: string): Promise<number | null> {
    const allowance = await this.#allowance(agentId);
    if (allowance && allowance.usd <= 0) {
      throw new PermissionError(`Budget exhausted: ${agentId} may spend at most ${allowance.limit}. ${allowance.reason}`);
    }
    return allowance?.usd ?? null;
  }

  get requiresIsolation(): boolean {
    return !!this.#options.sandbox?.required;
  }

  /** Whether any runtime is configured with a usable access method. */
  get enabled(): boolean {
    return this.runtimes().length > 0;
  }

  /** The runtimes this server can start agents with (ADR 0028). */
  runtimes(): AgentRuntime[] {
    return this.#ready().map((launcher) => launcher.runtime);
  }

  /** Every runtime set up on this server, and how it authenticates; null where it can't (ADR 0032). */
  runtimeAccess(): Map<AgentRuntime, RuntimeAccess | null> {
    return new Map(this.#options.launchers.map((launcher) => [launcher.runtime, launcher.access]));
  }

  #ready(): AgentLauncher[] {
    return this.#options.launchers.filter((launcher) => launcher.access !== null);
  }

  roles(): RoleDefinition[] {
    return [...this.#options.roles.values()];
  }

  /** Repositories roles that write code may work on. */
  repos(): string[] {
    return [...this.#options.repos];
  }

  /** Whether an agent currently has a queued or running run on this case. */
  async hasActiveRun(caseId: string, agentId: string): Promise<boolean> {
    const runs = await listRunsOfCase(this.#pool, caseId);
    return runs.some((run) => run.agentId === agentId && isRunActive(run.status));
  }

  /** Whether Trimtab's managed `implementer` can check out and push revisions to this PR directly. */
  async canRevisePull(pull: Pick<PullRequest, 'caseId' | 'repo' | 'head'>): Promise<boolean> {
    if (!this.enabled || !this.#options.workspace || !this.#options.repos.includes(pull.repo)) return false;
    const role = this.#options.roles.get('implementer');
    if (!role || !role.workspace || !roleWritesCode(role)) return false;
    if (!pull.head.startsWith('agent/')) return false;
    const assignment = this.#effective((await getAssignment(this.#pool, role.id)) ?? role);
    if (!this.#launcherFor(assignment.runtime)) return false;
    if (this.requiresIsolation) {
      const caseOfRun = await getCase(this.#pool, pull.caseId).catch(() => null);
      if (!caseOfRun || pull.head !== `agent/${caseReference(caseOfRun.number).toLowerCase()}`) return false;
    }
    try {
      await this.#projects?.checkRun(pull.caseId, role.id, pull.repo);
    } catch {
      return false;
    }
    try {
      const agent = await getAgent(this.#pool, role.id);
      if (agent.status !== 'active') return false;
    } catch (error) {
      if (!(error instanceof NotFoundError)) throw error;
    }
    return true;
  }

  /**
   * Every role is an agent of the same id (ADR 0010). Roles without one are registered by Trimtab,
   * without a token: Trimtab authenticates their runs with run tokens. An admin can still issue one.
   */
  #ensureRoleAgents(): Promise<void> {
    this.#rolesRegistered ??= ensureAgents(
      this.#pool,
      this.roles().map((role) => ({ id: role.id, description: role.description })),
      RUNNER,
    ).then(
      () => undefined,
      (error: unknown) => {
        // Try again next time rather than remember the failure.
        this.#rolesRegistered = null;
        throw error;
      },
    );
    return this.#rolesRegistered;
  }

  /** External workers bring their own defaults. Only an explicit admin assignment overrides them. */
  async externalAssignment(agentId: string): Promise<Pick<AgentAssignment, 'runtime' | 'model'> | null> {
    const assignment = await getAssignment(this.#pool, agentId);
    return assignment ? { runtime: assignment.runtime, model: assignment.model } : null;
  }

  /** Every role with what it works with now. */
  async assignments(): Promise<{ role: RoleDefinition; assignment: EffectiveAssignment }[]> {
    await this.#ensureRoleAgents();
    const stored = new Map((await listAssignments(this.#pool)).map((assignment) => [assignment.agentId, assignment]));
    return this.roles().map((role) => ({ role, assignment: this.#effective(stored.get(role.id) ?? role) }));
  }

  /**
   * What every agent with a role or an assignment works with, by agent id. Agents without a role
   * run outside Trimtab; their assignment records what they run on, for people to see.
   */
  async worksWith(): Promise<({ agentId: string; role: boolean } & EffectiveAssignment)[]> {
    const stored = await listAssignments(this.#pool);
    const ofRoles = (await this.assignments()).map(({ role, assignment }) => ({ agentId: role.id, role: true, ...assignment }));
    const ofOthers = stored
      .filter((assignment) => !this.#options.roles.has(assignment.agentId))
      .map((assignment) => ({ agentId: assignment.agentId, role: false, ...this.#effective(assignment) }));
    return [...ofRoles, ...ofOthers].sort((a, b) => a.agentId.localeCompare(b.agentId));
  }

  /**
   * Sets which runtime and model an agent works with (ADR 0028), audited as `agent.assigned`; runs
   * already requested keep theirs. A role must get a runtime this server has, since Trimtab starts
   * it; an agent without a role runs elsewhere, so its assignment only records what it runs on.
   */
  async assign(command: AssignCommand): Promise<EffectiveAssignment> {
    await this.#ensureRoleAgents();
    const role = this.#options.roles.get(command.agentId);
    if (role && !this.#launcherFor(command.runtime)) {
      throw new ValidationError(this.#unavailable(command.runtime));
    }
    const model = command.model?.trim() || null;
    if (model !== null && !isModelName(model)) throw new ValidationError(`"${model}" is not a model name`);
    const { pricing } = command;
    if (pricing && ![pricing.inputUsdPerMTok, pricing.outputUsdPerMTok].every((usd) => Number.isFinite(usd) && usd >= 0 && usd < 100_000_000)) {
      throw new ValidationError('Prices are US dollars per million tokens, zero or more');
    }
    const assigned = await assignAgent(this.#pool, { agentId: command.agentId, runtime: command.runtime, model, pricing, by: command.by });
    return this.#effective(assigned);
  }

  /**
   * Assigns one runtime and model to all managed roles (or all non-system agents) in a single
   * operation, auditing each agent's change individually as `agent.assigned`.
   */
  async assignAll(command: AssignAllCommand): Promise<{ updated: string[]; runtime: AgentRuntime; model: string | null; pricing: ModelPricing | null }> {
    await this.#ensureRoleAgents();
    const scope = command.scope ?? 'managed';
    const roleIds = this.roles().map((role) => role.id);
    let targetIds: string[];
    if (scope === 'managed') {
      targetIds = roleIds;
    } else {
      const agents = await listAgents(this.#pool);
      targetIds = [...new Set([...roleIds, ...agents.map((a) => a.id)])].filter((id) => id !== 'trimtab');
    }
    const includesManaged = targetIds.some((id) => this.#options.roles.has(id));
    if (includesManaged && !this.#launcherFor(command.runtime)) {
      throw new ValidationError(this.#unavailable(command.runtime));
    }
    const model = command.model?.trim() || null;
    if (model !== null && !isModelName(model)) throw new ValidationError(`"${model}" is not a model name`);
    const { pricing } = command;
    if (pricing && ![pricing.inputUsdPerMTok, pricing.outputUsdPerMTok].every((usd) => Number.isFinite(usd) && usd >= 0 && usd < 100_000_000)) {
      throw new ValidationError('Prices are US dollars per million tokens, zero or more');
    }
    const updated: string[] = [];
    for (const agentId of targetIds) {
      await assignAgent(this.#pool, { agentId, runtime: command.runtime, model, pricing, by: command.by });
      updated.push(agentId);
    }
    return { updated, runtime: command.runtime, model, pricing: pricing ?? publishedModelPricing(command.runtime, model) };
  }

  #effective(selection: RoleDefinition | AgentAssignment): EffectiveAssignment {
    const { runtime, model } = selection;
    const assigned = 'agentId' in selection ? selection : null;
    return { runtime, model, pricing: effectivePricing(runtime, model, assigned), assigned };
  }

  #launcherFor(runtime: AgentRuntime): AgentLauncher | undefined {
    return this.#ready().find((launcher) => launcher.runtime === runtime);
  }

  /** Why a runtime can't run here, and what can. */
  #unavailable(runtime: AgentRuntime): string {
    const setUp = this.#options.launchers.some((launcher) => launcher.runtime === runtime);
    const why = this.requiresIsolation ? 'is unavailable with the isolated model proxy'
      : setUp ? `has no API key on this server; set ${RUNTIME_API_KEYS[runtime].setting} on the Setup page` : 'is not set up on this server';
    return `${RUNTIME_NAMES[runtime]} ${why}. Available: ${this.#runtimeList()}`;
  }

  #runtimeList(): string {
    return this.runtimes().map((runtime) => RUNTIME_NAMES[runtime]).join(', ') || 'none';
  }

  /**
   * Cost budgets must be able to count every run (ADR 0028): a runtime that reports no price needs
   * published or explicitly assigned prices to turn its tokens into a budget estimate.
   */
  async #assertCostCounts(agentId: string, launcher: AgentLauncher, pricing: ModelPricing | null): Promise<void> {
    if (launcher.enforcesBudget || pricing) return;
    if ((await this.#costBudgets()).length === 0) return;
    throw new ValidationError(
      `${agentId} works with ${RUNTIME_NAMES[launcher.runtime]}, which reports tokens but no cost. The policy has cost budgets. Choose a model with built-in prices or enter both prices on the Agents page.`,
    );
  }

  runnerState(id: string): NonNullable<AgentRun['runnerState']> {
    const controller = this.#active.get(id);
    if (!controller) return 'unconfirmed';
    return controller.signal.aborted ? 'stopping' : 'tracking';
  }

  async get(id: string): Promise<AgentRun> {
    const run = await getRun(this.#pool, id);
    if (run.status === 'running') run.runnerState = this.runnerState(id);
    return run;
  }

  /** Newest first. Throws NotFoundError for an unknown case. */
  async ofCase(caseId: string): Promise<AgentRun[]> {
    await getCase(this.#pool, caseId);
    const runs = await listRunsOfCase(this.#pool, caseId);
    for (const run of runs) {
      if (run.status === 'running') run.runnerState = this.runnerState(run.id);
    }
    return runs;
  }

  /** Queues a run of the agent's role on the case and starts it if a slot is free. */
  async start(command: StartRunCommand): Promise<AgentRun> {
    const isolated = this.requiresIsolation;
    const requested = command.repo ?? command.pull?.repo;
    await this.#projects?.checkRun(command.caseId, command.agentId, requested);
    if (!this.enabled && isolated) throw new ValidationError('Check the isolated network, model proxy and supported runtimes before starting a job');
    if (!this.enabled) throw new ValidationError('Agent runs are off: set TRIMTAB_RUNNER (e.g. claude-code) to let Trimtab start agents');
    const { halt } = await getSwitches(this.#pool);
    if (halt) throw new PermissionError(`Trimtab is halted (${halt.reason}): no agent runs start until it is resumed`);
    const role = this.#options.roles.get(command.agentId);
    if (!role) throw new ValidationError(`There is no role ${command.agentId}; roles: ${[...this.#options.roles.keys()].join(', ') || 'none'}`);
    const task = command.task.trim();
    if (task === '') throw new ValidationError('A run needs a task');
    if (task.length > MAX_TASK_LENGTH) throw new ValidationError(`A task has at most ${MAX_TASK_LENGTH} characters`);
    const caseOfRun = await getCase(this.#pool, command.caseId);
    await this.#ensureRoleAgents();
    const assignment = this.#effective((await getAssignment(this.#pool, role.id)) ?? role);
    const launcher = this.#launcherFor(assignment.runtime);
    if (!launcher) {
      throw new ValidationError(`${role.id} can't run: ${this.#unavailable(assignment.runtime)}`);
    }
    await this.#assertCostCounts(role.id, launcher, assignment.pricing);
    await this.#assertAllowance(role.id);
    const sandboxMode = this.#sandboxModeFor(role);
    let workspace: AgentRun['workspace'] = role.workspace ? this.#workspaceFor(role, caseOfRun, caseOfRun.repository ?? requested) : null;
    if (command.pr !== undefined && !workspace) throw new ValidationError('Selecting a PR requires a configured repository workspace');
    if (command.headSha && command.pr === undefined) throw new ValidationError('A PR number is required with a head SHA');
    if (isolated && role.workspace && command.pull !== undefined && !workspace) {
      throw new ValidationError('PR jobs require a configured repository workspace');
    }
    if (isolated && workspace) workspace = await this.#pinPull(command, workspace, role);
    else if (workspace) workspace = await this.#resolveHostPull(command, workspace, role);
    const activePacks = await activeContextPacksForRepo(this.#pool, caseOfRun.repository ?? workspace?.repo ?? null);
    const contextVersions = activePacks.map((pack) => ({
      name: pack.name,
      version: pack.version,
      sha256: pack.sha256,
      repo: pack.repo,
    }));
    const run = await createRun(this.#pool, {
      caseId: caseOfRun.id,
      agentId: role.id,
      runtime: assignment.runtime,
      model: assignment.model,
      sandboxMode,
      isolated,
      contextVersions,
      task,
      workspace,
      startedBy: command.by,
      trigger: command.trigger ?? null,
    });
    await this.#pump();
    return getRun(this.#pool, run.id);
  }

  /** Ends a queued or running run now, recorded as cancelled by the person. */
  async cancel(id: string, by: Actor): Promise<AgentRun> {
    const cancelled = await finishRun(this.#pool, id, { status: 'cancelled', error: `Cancelled by ${by.id}` }, by);
    if (!cancelled) throw new ConflictError(`Run ${id} has ended already`);
    this.#active.get(id)?.abort('cancelled' satisfies AbortReason);
    return cancelled;
  }

  /**
   * Ends the queued and running runs of an agent, or of all agents (kill switches, ADR 0014),
   * recorded as cancelled by whoever flipped the switch. Returns how many were stopped.
   */
  async stopRuns(agentId: string | null, by: Actor, reason: string): Promise<number> {
    let stopped = 0;
    for (const run of await listActiveRuns(this.#pool, agentId ?? undefined)) {
      if (await finishRun(this.#pool, run.id, { status: 'cancelled', error: reason }, by)) stopped += 1;
      this.#active.get(run.id)?.abort('cancelled' satisfies AbortReason);
    }
    return stopped;
  }

  /** Buffered live output chunks for a run (verifies the run belongs to this tenant). */
  async outputOf(runId: string): Promise<{ run: AgentRun; chunks: RunOutputChunk[] }> {
    const run = await getRun(this.#pool, runId);
    return { run, chunks: [...(this.#outputs.get(runId)?.chunks ?? [])] };
  }

  /** Subscribes to live output chunks and completion for an active run. */
  subscribeOutput(
    runId: string,
    onChunk: (chunk: RunOutputChunk) => void,
    onDone: (status: FinishedRunStatus) => void,
  ): () => void {
    const state = this.#outputState(runId);
    state.listeners.add(onChunk);
    state.doneListeners.add(onDone);
    return () => {
      state.listeners.delete(onChunk);
      state.doneListeners.delete(onDone);
    };
  }

  #outputState(runId: string): RunOutputState {
    let state = this.#outputs.get(runId);
    if (!state) {
      state = { chunks: [], nextSeq: 1, listeners: new Set(), doneListeners: new Set() };
      this.#outputs.set(runId, state);
    }
    if (state.cleanupTimer) {
      clearTimeout(state.cleanupTimer);
      state.cleanupTimer = undefined;
    }
    return state;
  }

  #pushOutput(runId: string, stream: RunOutputChunk['stream'], text: string): void {
    if (!text) return;
    // Runtime writes can split one credential across chunks. In the pilot only emit server status.
    if (this.#projects?.restricted && stream !== 'status') return;
    const state = this.#outputState(runId);
    const chunk: RunOutputChunk = { seq: state.nextSeq++, stream, text: redactSensitiveText(text), at: new Date().toISOString() };
    state.chunks.push(chunk);
    if (state.chunks.length > MAX_OUTPUT_CHUNKS) state.chunks.splice(0, state.chunks.length - MAX_OUTPUT_CHUNKS);
    for (const listener of state.listeners) listener(chunk);
  }

  #finishOutput(runId: string, status: FinishedRunStatus): void {
    const state = this.#outputs.get(runId);
    if (!state) return;
    for (const listener of state.doneListeners) listener(status);
    state.listeners.clear();
    state.doneListeners.clear();
    state.cleanupTimer = setTimeout(() => this.#outputs.delete(runId), OUTPUT_RETENTION_MS);
    state.cleanupTimer.unref();
  }

  /** At startup: runs whose process died with the previous server are interrupted; queued ones start. */
  async resume(): Promise<void> {
    this.#stopping = false;
    await interruptRunningRuns(this.#pool);
    await this.#pump();
  }

  /** Stops every running agent (recorded as interrupted) and waits for them to be cleaned up. */
  async stop(): Promise<void> {
    this.#stopping = true;
    for (const controller of this.#active.values()) controller.abort('shutdown' satisfies AbortReason);
    await this.settled();
  }

  /** Resolves once no run is in progress in this process; for tests and shutdown. */
  async settled(): Promise<void> {
    while (this.#inFlight.size > 0) await Promise.allSettled([...this.#inFlight]);
  }

  #sandboxModeFor(role: RoleDefinition): SandboxMode {
    if (this.#options.sandbox?.required) return 'container';
    if (role.sandbox) return role.sandbox;
    return this.#options.sandbox?.enabled && role.workspace ? 'container' : 'host';
  }

  #sandboxSettingsFor(run: AgentRun, role: RoleDefinition): ContainerSandboxSettings | null {
    if (run.isolated && !this.#options.sandbox?.required) throw new ValidationError('Restore mandatory isolation before starting this job');
    if (this.#options.sandbox?.required) {
      if (!run.isolated || run.sandboxMode !== 'container') throw new ValidationError('Requeue this job under mandatory isolation');
      return this.#options.sandbox;
    }
    if ((run.sandboxMode ?? 'host') !== 'container') return null;
    const base = this.#options.sandbox ?? { enabled: true, ...DEFAULT_CONTAINER_SANDBOX };
    return {
      dockerCommand: base.dockerCommand,
      image: role.sandboxImage || base.image,
      cpus: base.cpus,
      memory: base.memory,
      pidsLimit: base.pidsLimit,
      network: base.network,
      mcpHostAlias: base.mcpHostAlias,
    };
  }

  async #pinPull(
    command: Pick<StartRunCommand, 'caseId' | 'repo' | 'pr' | 'pull' | 'headSha'>,
    workspace: NonNullable<AgentRun['workspace']>,
    role: RoleDefinition,
  ) {
    const { repo, branch } = workspace;
    const expected = command.pull;
    if (expected === null || (expected && expected.repo !== repo) || (command.repo && command.repo !== repo)) {
      throw new ValidationError('The triggering PR has no matching repository and revision');
    }
    const open = await openPullsForWorkspace(this.#pool, command.caseId, repo);
    const pr = expected?.pr ?? command.pr;
    if (pr === undefined && open.length > 1) throw new ValidationError('Select a PR number for this case');
    const pull = pr === undefined ? open[0] : open.find(p => p.number === pr);
    if (!pull && pr === undefined) return workspace;
    const expectedSha = expected?.headSha ?? command.headSha;
    if (!pull?.headSha || (expectedSha && expectedSha !== pull.headSha) || (expected && expected.base !== pull.base)) {
      throw new ValidationError('The PR changed, closed or has no recorded revision. Request a fresh run.');
    }
    if (roleWritesCode(role) && pull.head !== branch) throw new ValidationError('Only the assigned case branch can be edited');
    return { ...workspace, pull: { pr: pull.number, base: pull.base, headSha: pull.headSha } };
  }

  /** Whether this live run can commit changes in its host worktree via the `git_commit` MCP tool. */
  canCommitWorkspace(runId: string): boolean {
    const controller = this.#active.get(runId);
    return Boolean(this.#options.workspace && this.#hostWorktrees.has(runId) && controller && !controller.signal.aborted);
  }

  /**
   * Commits changes in an active host worktree from Trimtab's process so sandboxed coding agents
   * never need direct write access to `.git`. Nothing leaves the machine until `git_push` runs.
   */
  async commitWorkspace(
    runId: string,
    command: { message: string; paths?: readonly string[] },
  ): Promise<WorktreeCommitResult & { repo: string; branch: string }> {
    const controller = this.#active.get(runId);
    const entry = this.#hostWorktrees.get(runId);
    if (!this.#options.workspace || !entry || !entry.run.workspace || !controller || controller.signal.aborted) {
      throw new ValidationError('This run has no active writable host workspace');
    }
    const message = command.message.trim();
    if (!message || message.length > 4000) {
      throw new ValidationError('Commit message must be between 1 and 4000 characters');
    }
    try {
      const committed = await this.#options.workspace.commitWorktree(entry.workDir, {
        message,
        author: entry.author,
        paths: command.paths,
      });
      return { ...committed, repo: entry.run.workspace.repo, branch: entry.run.workspace.branch };
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : String(error));
    }
  }

  /**
   * For host-mode runs on cases with an open PR, pin the actual PR commit and (for writable roles
   * revising an `agent/*` branch) switch the workspace branch to the PR's head branch so revisions
   * push directly onto the open pull request instead of creating a stray `agent/tt-N` branch.
   */
  async #resolveHostPull(
    command: Pick<StartRunCommand, 'caseId' | 'pull' | 'pr' | 'headSha'>,
    workspace: NonNullable<AgentRun['workspace']>,
    role: RoleDefinition,
  ): Promise<NonNullable<AgentRun['workspace']>> {
    const triggered = command.pull;
    const writable = roleWritesCode(role);
    const open = await openPullsForWorkspace(this.#pool, command.caseId, workspace.repo);
    const requestedPr = triggered && triggered.repo === workspace.repo ? triggered.pr : command.pr;
    const requestedSha = triggered && triggered.repo === workspace.repo ? triggered.headSha : command.headSha;
    if (!writable) {
      if (triggered && triggered.repo === workspace.repo) {
        return { ...workspace, pull: { pr: triggered.pr, base: triggered.base, headSha: triggered.headSha } };
      }
      if (role.id !== 'reviewer' && requestedPr === undefined) return workspace;
      const pull = requestedPr !== undefined
        ? open.find((candidate) => candidate.number === requestedPr)
        : open.length === 1 ? open[0] : undefined;
      if (!pull) {
        if (requestedPr !== undefined) throw new ValidationError('The PR changed, closed or has no recorded revision. Request a fresh run.');
        return workspace;
      }
      if (!pull.headSha || (requestedSha && requestedSha !== pull.headSha)) {
        if (requestedPr !== undefined || requestedSha) throw new ValidationError('The PR changed, closed or has no recorded revision. Request a fresh run.');
        return workspace;
      }
      return { ...workspace, pull: { pr: pull.number, base: pull.base, headSha: pull.headSha } };
    }
    const pull = requestedPr !== undefined
      ? open.find((candidate) => candidate.number === requestedPr)
      : open.length === 1 ? open[0] : undefined;
    if (!pull) {
      if (requestedPr !== undefined) throw new ValidationError('The PR changed, closed or has no recorded revision. Request a fresh run.');
      return workspace;
    }
    if (!pull.headSha || (triggered && (triggered.headSha !== pull.headSha || triggered.base !== pull.base)) || (requestedSha && requestedSha !== pull.headSha)) {
      throw new ValidationError('The PR changed, closed or has no recorded revision. Request a fresh run.');
    }
    if (pull.head !== workspace.branch && !pull.head.startsWith('agent/')) return workspace;
    return { ...workspace, branch: pull.head, pull: { pr: pull.number, base: pull.base, headSha: pull.headSha } };
  }

  /** A run token can submit only the revision observed in its own live checkout. */
  async prepareProposal(command: ProposeActionCommand): Promise<void> {
    const { runId, type, target, payload } = command;
    if (!runId || !['git.push', 'pr.open', 'pr.review'].includes(type)) return;
    const settings = this.#options.sandbox;
    if (!settings?.required && !(await getRun(this.#pool, runId)).isolated) return;
    const job = this.#checkouts.get(runId);
    const signal = this.#active.get(runId)?.signal;
    const workspace = job?.run.workspace;
    if (!settings?.required || !job || !signal || signal.aborted || !workspace || workspace.repo !== target.repo ||
        job.run.caseId !== command.caseId || job.run.agentId !== command.agentId) {
      throw new ValidationError('This action requires the active isolated checkout for this case and repository');
    }
    if (type === 'pr.review') {
      const pull = workspace.pull;
      if (!pull || pull.pr !== target.pr || pull.headSha !== payload.commit) {
        throw new ValidationError('Review only the PR and commit checked out for this run');
      }
      return;
    }
    if (!job.writable) throw new ValidationError('This run has no write access to the repository');
    if (type === 'pr.open') {
      if (target.head !== workspace.branch || target.base !== job.defaultBranch || payload.draft === false) {
        throw new ValidationError('Open only a draft PR from the assigned case branch into the default branch');
      }
      return;
    }
    if (!this.#options.workspace || target.branch !== workspace.branch || typeof payload.commit !== 'string' ||
        !/^[0-9a-f]{40}$/.test(payload.commit)) throw new ValidationError('Push the exact commit on the assigned case branch');
    try {
      const bundle = await isolatedBundle(settings, runId, job.base, signal);
      await this.#options.workspace.importIsolatedCommit(workspace.repo, job.base, payload.commit, bundle);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : 'Cannot verify the isolated commit');
    }
  }

  #workspaceFor(role: RoleDefinition, caseOfRun: Case, requested: string | undefined): { repo: string; branch: string } | null {
    const optional = !roleWritesCode(role) && !role.tools.includes('Bash');
    if (!this.#options.workspace) {
      if (optional) return null;
      throw new ValidationError(`Role ${role.id} writes code and needs GitHub configured (TRIMTAB_GITHUB_*)`);
    }
    const { repos } = this.#options;
    const repo = requested ?? (repos.length === 1 ? repos[0] : undefined);
    if (!repo) {
      if (optional && repos.length === 0) return null;
      throw new ValidationError(`Role ${role.id} needs a repository: name one of ${repos.join(', ')}`);
    }
    if (!repos.includes(repo)) throw new ValidationError(caseOfRun.repository ? 'The case repository has no configured workspace'
      : `Trimtab may not work on repository ${repo}; configured: ${repos.join(', ')}`);
    // One branch per case, so a later run continues where the last one stopped.
    return { repo, branch: `agent/${caseReference(caseOfRun.number).toLowerCase()}` };
  }

  async #pump(): Promise<void> {
    const { timeoutMinutes, concurrency } = this.#options;
    while (this.enabled && !this.#stopping && this.#active.size < concurrency) {
      // Nothing starts while Trimtab is halted (a halt also cancels what was queued).
      if ((await getSwitches(this.#pool)).halt) return;
      const token = newToken(RUN_TOKEN_PREFIX, this.#tenantId);
      const timeoutMs = timeoutMinutes * 60_000;
      // A minute's grace, so the agent can still check its last action when the run is about to time out.
      const run = await claimNextQueuedRun(this.#pool, { hash: hashToken(token), expiresAt: new Date(Date.now() + timeoutMs + 60_000) });
      if (!run) return;
      const controller = new AbortController();
      this.#active.set(run.id, controller);
      // Starting the next queued run belongs to this one's work, so settled() also waits for it.
      const execution: Promise<void> = this.#execute(run, token, controller, timeoutMs)
        .finally(() => this.#active.delete(run.id))
        .then(() => this.#pump())
        .catch(this.#options.onError)
        .finally(() => this.#inFlight.delete(execution));
      this.#inFlight.add(execution);
    }
  }

  async #execute(run: AgentRun, token: string, controller: AbortController, timeoutMs: number): Promise<void> {
    const timer = setTimeout(() => controller.abort('timeout' satisfies AbortReason), timeoutMs);
    // Absolute: git creates worktrees relative to the working copy, the agent starts relative to the server.
    const workDir = resolve(this.#options.runsDir, run.id);
    let launched: LaunchResult | null = null;
    let failure: string | null = null;
    let pricing: ModelPricing | null = null;
    let role: RoleDefinition | undefined;
    try {
      // Queued runs may have survived a restart with different deployment grants.
      await this.#projects?.checkRun(run.caseId, run.agentId, run.workspace?.repo);
      role = this.#options.roles.get(run.agentId);
      if (!role) throw new Error(`Role ${run.agentId} is no longer defined`);
      // What it was requested with; runs from before runtimes were recorded ran on Claude Code.
      const runtime = run.runtime ?? 'claude-code';
      const launcher = this.#launcherFor(runtime);
      if (!launcher) throw new Error(`${RUNTIME_NAMES[runtime]} is no longer set up on this server`);
      pricing = effectivePricing(runtime, run.model, await getAssignment(this.#pool, run.agentId));
      await this.#assertCostCounts(run.agentId, launcher, pricing);
      const sandbox = this.#sandboxSettingsFor(run, role);
      const baseBranch = await this.#prepare(run, workDir, role);
      // Stopped while it was being prepared (a kill switch, a person): the agent never starts.
      if (controller.signal.aborted) throw new Error('Stopped before the agent started');
      // Checked again at launch: the agent's other runs may have spent the budget while this one waited.
      const maxBudgetUsd = await this.#assertAllowance(run.agentId);
      const contextPacks = await loadContextPackVersions(this.#pool, run.contextVersions ?? []);
      this.#pushOutput(
        run.id,
        'status',
        `Starting ${run.agentId} on ${RUNTIME_NAMES[runtime]}${run.model ? ` (${run.model})` : ''}${sandbox ? ` in container (${sandbox.image})` : ''}…\n`,
      );
      const author = { name: `${run.agentId} (Trimtab agent)`, email: `${run.agentId}@agents.trimtab.invalid` };
      const useCommitTool = Boolean(!run.isolated && !sandbox && run.workspace && roleWritesCode(role) && this.#options.workspace);
      if (useCommitTool) {
        this.#hostWorktrees.set(run.id, { run, workDir, author });
      }
      launched = await launcher.launch({
        runId: run.id,
        role,
        model: run.model,
        prompt: promptFor(await getCase(this.#pool, run.caseId), run, role, baseBranch, contextPacks, useCommitTool),
        mcpUrl: this.#options.mcpUrl,
        token,
        workDir,
        author,
        signal: controller.signal,
        maxBudgetUsd,
        onOutput: (stream, chunk) => this.#pushOutput(run.id, stream, chunk),
        sandbox,
      });
    } catch (error) {
      failure = error instanceof Error ? error.message : String(error);
    } finally {
      this.#checkouts.delete(run.id);
      this.#hostWorktrees.delete(run.id);
      clearTimeout(timer);
    }

    const aborted = controller.signal.aborted ? (controller.signal.reason as AbortReason) : null;
    let status: FinishedRunStatus = aborted ? STATUS_FOR_ABORT[aborted] : launched?.ok ? 'succeeded' : 'failed';
    let missingOutcome: string | null = null;
    if (status === 'succeeded' && run.workspace?.pull && role) {
      const proposedTypes = await actionTypesProposedByRun(this.#pool, run.id).catch((): string[] => []);
      const pushTypes = new Set(['git.push', 'github.pr.revise', 'github.pr.publish']);
      if (roleWritesCode(role) && !proposedTypes.some((type) => pushTypes.has(type))) {
        status = 'failed';
        missingOutcome = proposedTypes.length === 0
          ? `${run.agentId} finished without pushing a commit or proposing any action for PR #${run.workspace.pull.pr}.`
          : `${run.agentId} finished without pushing a new commit for PR #${run.workspace.pull.pr} (only proposed: ${proposedTypes.join(', ')}).`;
      } else if (
        !roleWritesCode(role) &&
        run.trigger &&
        (run.trigger.rule === 'review-pull-request' || run.trigger.rule === 'review-updated-pull-request') &&
        !proposedTypes.includes('pr.review')
      ) {
        status = 'failed';
        missingOutcome = `${run.agentId} finished without submitting a structured pr.review verdict for PR #${run.workspace.pull.pr}.`;
      }
    }
    this.#pushOutput(run.id, 'status', `Run finished: ${status.replace('_', ' ')}\n`);
    this.#finishOutput(run.id, status);
    // Cleaned up first, so a run recorded as ended has left nothing behind.
    await this.#cleanUp(run, workDir).catch(this.#options.onError);
    try {
      // Null if a person cancelled it first; that outcome stands.
      await finishRun(this.#pool, run.id, {
        status,
        result: launched?.result ?? null,
        error: aborted === 'timeout' ? `No result after ${this.#options.timeoutMinutes} minutes` : (failure ?? missingOutcome ?? launched?.error ?? null),
        sessionId: launched?.sessionId ?? null,
        ...costOf(launched, pricing),
        turns: launched?.turns ?? null,
        inputTokens: launched?.inputTokens ?? null,
        outputTokens: launched?.outputTokens ?? null,
      });
    } catch (error) {
      this.#options.onError(error);
    }
  }

  async #prepare(run: AgentRun, workDir: string, role: RoleDefinition): Promise<string | null> {
    if (run.isolated && run.workspace && (!this.#options.workspace || !this.#options.repos.includes(run.workspace.repo))) {
      throw new ValidationError('The assigned repository is no longer available');
    }
    if (run.workspace && this.#options.workspace) {
      const readOnly = !roleWritesCode(role);
      this.#pushOutput(
        run.id,
        'status',
        `Preparing ${readOnly ? 'read-only ' : ''}git workspace for ${run.workspace.repo} (${run.workspace.branch})…\n`,
      );
      await mkdir(this.#options.runsDir, { recursive: true });
      if (run.isolated) {
        const { repo, branch, pull } = run.workspace;
        if (pull) {
          await this.#pinPull({ caseId: run.caseId, pull: { ...pull, repo } }, run.workspace, role);
        }
        const base = await this.#options.workspace.addIsolatedCheckout(repo, workDir, branch, pull);
        const defaultBranch = await this.#options.workspace.defaultBranchOf(repo);
        this.#checkouts.set(run.id, { run, base, writable: !readOnly, defaultBranch });
        return defaultBranch;
      }
      if (run.workspace.pull) {
        await this.#options.workspace.addPullWorktree(run.workspace.repo, workDir, run.workspace.pull, { readOnly, branch: run.workspace.branch });
        return run.workspace.pull.base;
      }
      await this.#options.workspace.addWorktree(run.workspace.repo, workDir, run.workspace.branch, { readOnly });
      return this.#options.workspace.defaultBranchOf(run.workspace.repo).catch(() => null);
    }
    await mkdir(workDir, { recursive: true });
    return null;
  }

  async #cleanUp(run: AgentRun, workDir: string): Promise<void> {
    if (!run.isolated && !this.#options.sandbox?.required && run.workspace && this.#options.workspace) {
      await this.#options.workspace.removeWorktree(run.workspace.repo, workDir).catch(() => undefined);
    }
    await rm(workDir, { recursive: true, force: true });
  }
}
