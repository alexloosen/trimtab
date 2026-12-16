import { CASE_HISTORY_KINDS, type Actor, type CaseHistoryEvent, type StepControl } from '@trimtab/core';
import type { Pool } from './pool.ts';

interface HistoryRow extends Omit<CaseHistoryEvent, 'seq' | 'at' | 'actor'> {
  seq: string;
  at: Date;
  actorType: Actor['type'];
  actorId: string;
}

/** Compare reports within each attempt, even if another worker reports between two heartbeats.
 * Project only the fields needed for the story. Never transfer raw audit payloads to this view. */
export async function listCaseHistory(pool: Pool, id: string): Promise<CaseHistoryEvent[]> {
  const result = await pool.query<HistoryRow>(
    `WITH milestones AS (
       SELECT seq, occurred_at AS at, event_type AS kind, subject_id AS "subjectId",
              actor_type AS "actorType", actor_id AS "actorId",
              COALESCE(payload->>'reportedAgent', payload->>'agentId') AS agent,
              payload->>'stage' AS stage, payload->>'status' AS status,
              CASE WHEN event_type = 'action.proposed' THEN 1
                   WHEN event_type LIKE 'action.%' THEN (payload->>'revision')::integer END AS revision,
              CASE
                -- Human feedback is stored outside the audit. Match its digest even for historical events.
                WHEN actor_type = 'human' AND event_type = 'case.note' THEN
                  (SELECT m.text_body FROM messages m
                   WHERE m.case_id = $1 AND m.id::text = subject_id
                     AND encode(sha256(convert_to(m.text_body, 'UTF8')), 'hex') = payload->>'bodySha256')
                WHEN actor_type = 'human' AND event_type IN ('pull_request.review', 'pull_request.comment') THEN
                  (SELECT e.body FROM pull_requests p JOIN pull_request_events e ON e.pull_request_id = p.id
                   WHERE p.case_id = $1 AND p.id::text = subject_id AND e.author = actor_id
                     AND event_type = 'pull_request.' || e.kind
                     AND encode(sha256(convert_to(e.body, 'UTF8')), 'hex') = payload->>'bodySha256'
                   LIMIT 1)
                WHEN event_type IN ('case.closed', 'case.reopened') THEN payload->>'reason'
                WHEN actor_type = 'human' THEN COALESCE(payload->>'comment', payload->>'reason', payload->>'evidence')
              END AS comment,
              COALESCE(payload->>'step', payload->'claim'->>'step') AS step,
              (payload->'claim'->>'requestRevision')::integer AS "requestRevision",
              CASE WHEN event_type = 'external_run.reported' THEN payload->'claim'->'source' END AS source,
              CASE WHEN event_type = 'action.proposed' THEN payload->>'externalRunId' END AS "externalRunId",
              CASE WHEN event_type = 'external_run.reported' THEN payload->'details'->>'runtime' END AS runtime,
              CASE WHEN event_type = 'external_run.reported' THEN payload->'details'->>'model' END AS model,
              payload->>'verdict' AS verdict, COALESCE(payload->>'mode', payload->>'kind') AS mode,
              payload->>'executionId' AS "executionId", payload->'details'->>'workflowId' AS "workflowId",
              CASE WHEN event_type = 'external_run.reported' THEN (payload->>'attempt')::integer END AS attempt
       FROM audit_entries
       WHERE case_id = $1 AND event_type = ANY($2::text[])
         AND (event_type <> 'external_run.reported' OR payload->>'status' <> 'skipped')
         AND (event_type <> 'action.proposed' OR EXISTS (
           SELECT 1 FROM actions a WHERE a.case_id = $1 AND a.id::text = subject_id
             AND (a.requested_by_type IS NULL OR a.type IN ('worker.stop','worker.release_lock'))))
     ), transitions AS (
       SELECT *, lag(ARRAY[agent, stage, status, runtime, model]) OVER (PARTITION BY "subjectId", kind ORDER BY seq) AS prior
       FROM milestones
     )
     SELECT seq, at, kind, "subjectId", "actorId", "actorType", agent, stage, transitions.status,
            revision, comment, step, "requestRevision", source, verdict, mode, "executionId", "workflowId", attempt,
            "externalRunId", runtime, model, COALESCE(c.mapping->>'name',
              (ws.mapping->>'workflowName') || ' · ' || (ws.mapping#>>'{node,name}')) AS connection
     FROM transitions
     LEFT JOIN workflow_attempts w ON kind = 'external_run.reported' AND w.run_id::text = "subjectId"
     LEFT JOIN workflow_connections c ON c.id = w.connection_id
     LEFT JOIN workflow_step_runs wr ON kind = 'external_run.reported' AND wr.run_id::text = "subjectId"
     LEFT JOIN workflow_steps ws ON ws.id = wr.link_id
     WHERE kind <> 'external_run.reported' OR prior IS DISTINCT FROM ARRAY[agent, stage, transitions.status, runtime, model]
     ORDER BY seq`,
    [id, CASE_HISTORY_KINDS],
  );
  return result.rows.map(({ seq, at, actorType, actorId, ...entry }) => ({
    ...entry, seq: Number(seq), at: at.toISOString(), actor: { type: actorType, id: actorId },
  }));
}

export async function listStepControls(pool: Pool, caseId: string): Promise<StepControl[]> {
  const { rows } = await pool.query<StepControl & { connection: string | null }>(
    `SELECT DISTINCT r.claim_step AS step, COALESCE(c.held, false) AS held,
            COALESCE(c.version, 0) AS version, c.reason, wc.mapping->>'name' AS connection
     FROM external_runs r LEFT JOIN external_step_controls c ON c.case_id = r.case_id AND c.step = r.claim_step
     LEFT JOIN workflow_attempts w ON w.run_id = r.id
     LEFT JOIN workflow_connections wc ON wc.id = w.connection_id
     WHERE r.case_id = $1 AND r.claim_outcome = 'start'
     ORDER BY step`, [caseId],
  );
  return rows.map(({ connection, ...control }) => connection ? { ...control, name: connection } : control);
}
