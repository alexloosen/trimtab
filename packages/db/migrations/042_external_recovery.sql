-- Late observations remain in history. Current alerts are a projection, so they
-- disappear as soon as another attempt owns the work, even across a restart.
CREATE VIEW external_run_activity AS
SELECT r.*, (
  EXISTS (SELECT 1 FROM external_runs n WHERE n.execution_id = r.execution_id AND n.attempt > r.attempt)
  OR EXISTS (SELECT 1 FROM external_runs n
             WHERE n.case_id = r.case_id AND n.claim_step = r.claim_step
               AND n.claim_outcome = 'start' AND n.request_revision > r.request_revision)
) AS superseded
FROM external_runs r;
