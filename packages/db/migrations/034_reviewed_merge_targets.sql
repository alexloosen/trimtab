-- Historical triggers without a provable target require fresh review.
ALTER TABLE pipeline_triggers ADD COLUMN reviewed_pull jsonb;
ALTER TABLE actions ADD COLUMN proposal_trigger_id uuid UNIQUE;
CREATE INDEX actions_merge_target ON actions
  (case_id, (target->>'repo'), (target->>'pr'), (target->>'base'), (target->>'headSha'))
  WHERE type = 'pr.merge' AND status IN ('queued', 'approved', 'executing', 'executed');
