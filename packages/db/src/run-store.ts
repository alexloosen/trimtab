import { createHash, randomUUID } from 'node:crypto';
import {
  caseReference,
  ConflictError,
  NotFoundError,
  PermissionError,
  redactSensitiveText,
  RUNNER,
  type Actor,
  type ActorType,
  type AgentRun,
  type AgentRuntime,
  type ContextPackRef,
  type FinishedRunStatus,
  type ModelPricing,
  type RunStatus,
  type SandboxMode,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { assertCaseAvailable } from './case-resolution-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface RunRow {
  id: string;
  case_id: string;
  agent_id: string;
  task: string;
  status: RunStatus;
  started_by_type: ActorType;
  started_by_id: string;
  workspace_repo: string | null;
  workspace_branch: string | null;
  workspace_pull: NonNullable<AgentRun['workspace']>['pull'] | null;
  isolated: boolean;
  sandbox_mode: SandboxMode;
  context_versions: ContextPackRef[];
  pipeline_version: string | null;
  trigger_rule: string | null;
  session_id: string | null;
  result: string | null;
  error: string | null;
  cost_usd: string | null;
  turns: number | null;
  runtime: AgentRuntime | null;
  model: string | null;
  // bigint comes back as a string.
  input_tokens: string | null;
  output_tokens: string | null;
  created_at: Date;
  started_at: Date | null;
  finished_at: Date | null;
}

function toRun(row: RunRow): AgentRun {
  return {
    id: row.id,
    caseId: row.case_id,
    agentId: row.agent_id,
    runtime: row.runtime,
    model: row.model,
    task: row.task,
    status: row.status,
    startedBy: { type: row.started_by_type, id: row.started_by_id },
    workspace: row.workspace_repo && row.workspace_branch ? {
      repo: row.workspace_repo, branch: row.workspace_branch, ...(row.workspace_pull ? { pull: row.workspace_pull } : {}),
    } : null,
    ...(row.isolated ? { isolated: true } : {}),
    sandboxMode: row.sandbox_mode ?? 'host',
    contextVersions: Array.isArray(row.context_versions) ? row.context_versions : [],
    trigger: row.pipeline_version && row.trigger_rule ? { pipelineVersion: row.pipeline_version, rule: row.trigger_rule } : null,
    sessionId: row.session_id,
    result: row.result,
    error: row.error,
    // numeric comes back as a string, to keep its precision.
    costUsd: row.cost_usd === null ? null : Number(row.cost_usd),
    turns: row.turns,
    inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
    outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
    createdAt: row.created_at.toISOString(),
    startedAt: row.started_at?.toISOString() ?? null,
    finishedAt: row.finished_at?.toISOString() ?? null,
  };
}

const UNIQUE_VIOLATION = '23505';
const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export interface CreateRunInput {
  caseId: string;
  agentId: string;
  task: string;
  workspace: AgentRun['workspace'];
  isolated?: boolean;
  startedBy: Actor;
  /** What it runs on (ADR 0028). */
  runtime: AgentRuntime;
  model: string | null;
  sandboxMode?: SandboxMode;
  contextVersions?: ContextPackRef[];
  /** Set when a pipeline rule starts the run. */
  trigger?: { pipelineVersion: string; rule: string } | null;
}

/**
 * Queues a run, audited as `agent.run_requested` (with a hash of the task, which may quote the
 * customer). A case has at most one queued or running run; a second one is a ConflictError.
 */
export async function createRun(pool: Pool, input: CreateRunInput): Promise<AgentRun> {
  return withTransaction(pool, async (client) => {
    const parent = await client.query<{ number: string }>('SELECT number FROM cases WHERE id = $1 FOR SHARE', [input.caseId]);
    if (!parent.rows[0]) throw new NotFoundError('Case', input.caseId);
    await assertCaseAvailable(client, input.caseId);
    const agent = await client.query<{ status: string }>('SELECT status FROM agents WHERE id = $1 FOR SHARE', [input.agentId]);
    if (!agent.rows[0]) throw new NotFoundError('Agent', input.agentId);
    if (agent.rows[0].status !== 'active') throw new PermissionError(`Agent ${input.agentId} is ${agent.rows[0].status}`);

    let row: RunRow | undefined;
    try {
      const inserted = await client.query<RunRow>(
        `INSERT INTO agent_runs (id, case_id, agent_id, task, started_by_type, started_by_id, workspace_repo, workspace_branch,
                                 pipeline_version, trigger_rule, runtime, model, sandbox_mode, context_versions, isolated, workspace_pull)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb, $15, $16)
         RETURNING *`,
        [
          randomUUID(),
          input.caseId,
          input.agentId,
          redactSensitiveText(input.task),
          input.startedBy.type,
          input.startedBy.id,
          input.workspace?.repo ?? null,
          input.workspace?.branch ?? null,
          input.trigger?.pipelineVersion ?? null,
          input.trigger?.rule ?? null,
          input.runtime,
          input.model,
          input.sandboxMode ?? 'host',
          JSON.stringify(input.contextVersions ?? []),
          input.isolated ?? false,
          input.workspace?.pull ?? null,
        ],
      );
      row = inserted.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new ConflictError(`${caseReference(Number(parent.rows[0].number))} already has an agent run in progress`);
      }
      throw error;
    }
    // The insert either returned a row or threw.
    const run = toRun(row!);
    await appendAudit(client, {
      actor: input.startedBy,
      eventType: 'agent.run_requested',
      subject: { type: 'agent_run', id: run.id },
      caseId: run.caseId,
      payload: {
        agentId: run.agentId,
        taskSha256: sha256(run.task),
        workspace: run.workspace,
        trigger: run.trigger,
        runtime: run.runtime,
        model: run.model,
        sandboxMode: run.sandboxMode ?? 'host',
        ...(run.isolated ? { isolated: true } : {}),
        ...(run.contextVersions && run.contextVersions.length > 0
          ? { contextVersions: run.contextVersions.map((c) => ({ name: c.name, version: c.version, sha256: c.sha256, repo: c.repo })) }
          : {}),
      },
    });
    return run;
  });
}

/**
 * Starts the oldest queued run, if any: it becomes `running` with the given token (stored as its
 * hash), audited as `agent.run_started`. Concurrent runners never claim the same run.
 */
export async function claimNextQueuedRun(pool: Pool, token: { hash: string; expiresAt: Date }): Promise<AgentRun | null> {
  return withTransaction(pool, async (client) => {
    const next = await client.query<{ id: string }>(
      `SELECT id FROM agent_runs WHERE status = 'queued' ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
    );
    const id = next.rows[0]?.id;
    if (!id) return null;
    const updated = await client.query<RunRow>(
      `UPDATE agent_runs SET status = 'running', started_at = now(), token_hash = $2, token_expires_at = $3
       WHERE id = $1 RETURNING *`,
      [id, token.hash, token.expiresAt],
    );
    const run = toRun(updated.rows[0]!);
    await appendAudit(client, {
      actor: RUNNER,
      eventType: 'agent.run_started',
      subject: { type: 'agent_run', id: run.id },
      caseId: run.caseId,
      payload: { agentId: run.agentId, tokenExpiresAt: token.expiresAt.toISOString() },
    });
    return run;
  });
}

export interface RunOutcome {
  status: FinishedRunStatus;
  result?: string | null;
  error?: string | null;
  sessionId?: string | null;
  costUsd?: number | null;
  /** Rates and cache usage for reconstructing an estimate after published prices change. */
  costEstimate?: { pricing: ModelPricing; cachedInputTokens: number };
  turns?: number | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
}

async function finish(client: PoolClient, id: string, outcome: RunOutcome, by: Actor): Promise<AgentRun | null> {
  // The token stops working with the run: its hash is gone.
  const updated = await client.query<RunRow>(
    `UPDATE agent_runs
        SET status = $2, finished_at = now(), token_hash = NULL, result = $3, error = $4, session_id = $5, cost_usd = $6, turns = $7,
            input_tokens = $8, output_tokens = $9
      WHERE id = $1 AND status IN ('queued', 'running')
      RETURNING *`,
    [
      id,
      outcome.status,
      outcome.result == null ? null : redactSensitiveText(outcome.result),
      outcome.error == null ? null : redactSensitiveText(outcome.error),
      outcome.sessionId && redactSensitiveText(outcome.sessionId) === outcome.sessionId ? outcome.sessionId : null,
      outcome.costUsd ?? null,
      outcome.turns ?? null,
      outcome.inputTokens ?? null,
      outcome.outputTokens ?? null,
    ],
  );
  const row = updated.rows[0];
  if (!row) return null;
  const run = toRun(row);
  await appendAudit(client, {
    actor: by,
    eventType: 'agent.run_finished',
    subject: { type: 'agent_run', id: run.id },
    caseId: run.caseId,
    payload: {
      agentId: run.agentId,
      status: run.status,
      costUsd: run.costUsd,
      ...(outcome.costEstimate && {
        costEstimate: { pricing: { ...outcome.costEstimate.pricing }, cachedInputTokens: outcome.costEstimate.cachedInputTokens },
      }),
      turns: run.turns,
      inputTokens: run.inputTokens,
      outputTokens: run.outputTokens,
      resultSha256: run.result === null ? null : sha256(run.result),
      errorSha256: run.error === null ? null : sha256(run.error),
    },
  });
  return run;
}

/**
 * Ends a queued or running run, audited as `agent.run_finished`. Returns null if it had ended
 * already, e.g. a run cancelled while its process was finishing.
 */
export async function finishRun(pool: Pool, id: string, outcome: RunOutcome, by: Actor = RUNNER): Promise<AgentRun | null> {
  return withTransaction(pool, (client) => finish(client, id, outcome, by));
}

/** Marks runs left running by a stopped server as interrupted: their processes are gone. */
export async function interruptRunningRuns(pool: Pool): Promise<AgentRun[]> {
  return withTransaction(pool, async (client) => {
    const running = await client.query<{ id: string }>(`SELECT id FROM agent_runs WHERE status = 'running' ORDER BY started_at FOR UPDATE`);
    const ended: AgentRun[] = [];
    for (const { id } of running.rows) {
      const run = await finish(client, id, { status: 'interrupted', error: 'The server stopped while the run was in progress' }, RUNNER);
      if (run) ended.push(run);
    }
    return ended;
  });
}

/** The running run a token belongs to; null for unknown, ended or expired tokens. */
export async function findRunByTokenHash(pool: Pool, tokenHash: string): Promise<AgentRun | null> {
  const result = await pool.query<RunRow>(`SELECT * FROM agent_runs WHERE token_hash = $1 AND status = 'running' AND token_expires_at > now()`, [
    tokenHash,
  ]);
  const row = result.rows[0];
  return row ? toRun(row) : null;
}

export async function getRun(pool: Pool, id: string): Promise<AgentRun> {
  const result = await pool.query<RunRow>('SELECT * FROM agent_runs WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Run', id);
  return toRun(row);
}

/** Newest first. */
export async function listRunsOfCase(pool: Pool, caseId: string): Promise<AgentRun[]> {
  const result = await pool.query<RunRow>('SELECT * FROM agent_runs WHERE case_id = $1 ORDER BY created_at DESC, id', [caseId]);
  return result.rows.map(toRun);
}

/** Action types proposed by a specific managed run (used to verify required outcomes like PR revision or review). */
export async function actionTypesProposedByRun(pool: Pool, runId: string): Promise<string[]> {
  const result = await pool.query<{ type: string }>('SELECT DISTINCT type FROM actions WHERE run_id = $1', [runId]);
  return result.rows.map((row) => row.type);
}

/** How many runs a case has had, in any state; the pipeline stops at its limit. */
export async function countRunsOfCase(pool: Pool, caseId: string): Promise<number> {
  const result = await pool.query<{ count: string }>('SELECT count(*) AS count FROM agent_runs WHERE case_id = $1', [caseId]);
  return Number(result.rows[0]?.count ?? 0);
}

/** Queued and running runs, of one agent or of all; for stopping them (ADR 0014). */
export async function listActiveRuns(pool: Pool, agentId?: string): Promise<AgentRun[]> {
  const result = await pool.query<RunRow>(
    `SELECT * FROM agent_runs WHERE status IN ('queued', 'running') AND ($1::text IS NULL OR agent_id = $1) ORDER BY created_at, id`,
    [agentId ?? null],
  );
  return result.rows.map(toRun);
}

/** The model cost of runs a pipeline started that ended within the window (ADR 0016). */
export async function pipelineSpendUsd(pool: Pool, minutes: number): Promise<number> {
  const result = await pool.query<{ usd: string | null }>(
    `SELECT sum(cost_usd) AS usd FROM agent_runs WHERE trigger_rule IS NOT NULL AND finished_at > now() - make_interval(mins => $1)`,
    [minutes],
  );
  return Number(result.rows[0]?.usd ?? 0);
}
