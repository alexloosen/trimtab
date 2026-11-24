-- An approver may change a queued action before approving it (ADR 0011). The action holds its
-- current version; the version the agent proposed is kept here, and every amendment is in the
-- audit log with both versions.
ALTER TABLE actions
  ADD COLUMN original_target    jsonb,
  ADD COLUMN original_payload   jsonb,
  ADD COLUMN amended_by_type    text CHECK (amended_by_type IN ('agent', 'human', 'system')),
  ADD COLUMN amended_by_id      text,
  ADD COLUMN amended_at         timestamptz,
  ADD COLUMN amendment_comment  text,
  ADD CONSTRAINT actions_amendment_complete CHECK (
    (amended_at IS NULL) = (amended_by_id IS NULL)
    AND (amended_at IS NULL) = (original_target IS NULL)
    AND (amended_at IS NULL) = (original_payload IS NULL)
  );
