/** Both activity queries alias the attempt as e. Read only its first report via audit_entries_subject.
 * The latest heartbeat has no trigger and another attempt on the same step can have a different one. */
export const externalRunOrigin = `COALESCE(
  (SELECT json_build_object('kind', 'connection', 'name', (s.mapping->>'workflowName') || ' · ' || (s.mapping#>>'{node,name}'))
     FROM workflow_step_runs w JOIN workflow_steps s ON s.id = w.link_id
     WHERE w.run_id = e.id AND s.reporter_id = e.reporter_id),
  (SELECT json_build_object('kind', 'connection', 'name', c.mapping->>'name')
     FROM workflow_attempts w JOIN workflow_connections c ON c.id = w.connection_id
     WHERE w.run_id = e.id AND c.reporter_id = e.reporter_id),
  CASE WHEN e.claim_outcome = 'start' THEN
    (SELECT CASE WHEN payload->'claim'->'source' IS NOT NULL THEN json_build_object(
       'kind', 'reported', 'scheduler', payload#>>'{claim,source,scheduler}',
       'trigger', payload#>>'{claim,source,trigger}', 'worker', payload#>>'{claim,source,worker}') END
     FROM audit_entries
     WHERE subject_type = 'external_run' AND subject_id = e.id::text
       AND case_id = e.case_id AND event_type = 'external_run.reported'
     ORDER BY seq LIMIT 1)
  END)`;
