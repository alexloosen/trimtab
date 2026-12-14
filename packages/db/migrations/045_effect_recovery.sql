-- Existing failed actions have no evidence about the point at which their connector failed.
ALTER TABLE actions
  ADD COLUMN execution_connector text,
  ADD COLUMN recovery_started_at timestamptz,
  ADD COLUMN reconciliation text CHECK (reconciliation IN ('required', 'observed', 'absent')),
  ADD CONSTRAINT reconciliation_on_failure CHECK (reconciliation IS NULL OR status = 'failed');

-- A zero failure count means that the producing transaction committed the work to do.
ALTER TABLE action_followups
  DROP CONSTRAINT action_followups_kind_check,
  ADD CONSTRAINT action_followups_kind_check
    CHECK (kind IN ('approval_mail', 'approval_chat', 'pull_request_mail', 'artifacts')),
  ALTER COLUMN failures SET DEFAULT 0,
  ALTER COLUMN retry_at SET DEFAULT now(),
  ADD COLUMN lease uuid,
  ADD COLUMN draft boolean;

CREATE INDEX action_followups_due ON action_followups (retry_at) WHERE failures < 5;
