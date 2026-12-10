-- Track automated PR review state against head_sha and allow deterministic pipeline action proposals (Phase 7.7).
ALTER TABLE pull_requests
  ADD COLUMN head_sha           text,
  ADD COLUMN review_status      text NOT NULL DEFAULT 'pending_review'
    CHECK (review_status IN ('pending_review', 'approved', 'changes_requested')),
  ADD COLUMN reviewed_head_sha  text,
  ADD COLUMN reviewed_by        text,
  ADD COLUMN reviewed_at        timestamptz,
  ADD COLUMN review_summary     text;

ALTER TABLE pull_request_events
  ADD COLUMN verdict   text,
  ADD COLUMN head_sha  text;

ALTER TABLE pipeline_triggers
  ADD COLUMN propose_type  text,
  ADD COLUMN action_id     uuid REFERENCES actions (id) ON DELETE SET NULL;
