-- A participating workflow reserves work when it opens an attempt. Passive reports
-- and attempts from before this migration have no claim, even if they mention a PR.
ALTER TABLE external_runs
  ADD COLUMN claim_step text,
  ADD COLUMN request_revision integer CHECK (request_revision > 0),
  ADD COLUMN claim_outcome text CHECK (claim_outcome IN ('start', 'already_running', 'already_completed', 'needs_reconciliation')),
  ADD CHECK (num_nonnulls(claim_step, request_revision, claim_outcome) IN (0, 3)),
  ADD CHECK (claim_outcome IS NULL OR
             CASE WHEN claim_outcome = 'start' THEN started_at IS NOT NULL
                  ELSE status = 'skipped' AND skip_reason = claim_outcome AND started_at IS NULL END);

-- A skipped poll never owns the step. The owner survives every later snapshot.
CREATE UNIQUE INDEX external_step_grant ON external_runs (case_id, claim_step, request_revision)
  WHERE claim_outcome = 'start';
