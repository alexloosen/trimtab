ALTER TABLE actions
  ADD COLUMN risk_reason       text,
  ADD COLUMN decided_by_type   text CHECK (decided_by_type IN ('agent', 'human', 'system')),
  ADD COLUMN decided_by_id     text,
  ADD COLUMN decided_at        timestamptz,
  ADD COLUMN decision_comment  text,
  ADD CONSTRAINT actions_decision_complete CHECK (
    (decided_by_type IS NULL) = (decided_by_id IS NULL)
    AND (decided_by_type IS NULL) = (decided_at IS NULL)
  );

CREATE INDEX actions_queue ON actions (created_at) WHERE status = 'queued';
