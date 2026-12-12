ALTER TABLE actions ADD COLUMN revision integer NOT NULL DEFAULT 1 CHECK (revision > 0);
-- Previously issued mail has no provable revision. Those links require a fresh console decision.
ALTER TABLE approval_requests ADD COLUMN revision integer CHECK (revision > 0);
CREATE INDEX actions_plan_review_revision ON actions
  (case_id, (target->>'planActionId'), (target->>'planRevision'), created_at DESC)
  WHERE type = 'plan.review' AND status = 'executed';
