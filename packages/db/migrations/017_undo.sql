-- Undo actions are proposed by Trimtab's own agent on a person's request (ADR 0017); the person is
-- recorded here and as the actor of the action.proposed audit entry.
ALTER TABLE actions
  ADD COLUMN requested_by_type text,
  ADD COLUMN requested_by_id text,
  ADD CONSTRAINT actions_requested_by_complete CHECK ((requested_by_type IS NULL) = (requested_by_id IS NULL));
