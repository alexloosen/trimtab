ALTER TABLE cases
  ADD COLUMN ticket_observation jsonb,
  ADD COLUMN ticket_issue text,
  ADD COLUMN resolution jsonb,
  ADD COLUMN resolution_revision integer NOT NULL DEFAULT 1 CHECK (resolution_revision > 0),
  ADD COLUMN revision_started_at timestamptz NOT NULL DEFAULT '-infinity';

-- A reply can have at most one automatic close, even if the decision was a refusal.
CREATE UNIQUE INDEX one_automatic_close_per_reply ON actions (case_id, (target->>'replyId'))
  WHERE type = 'clickup.triage.close' AND requested_by_type = 'system';
CREATE INDEX answered_features ON actions (case_id, created_at)
  WHERE type = 'clickup.triage.reply' AND status = 'executed' AND payload->>'outcome' = 'already_implemented';
