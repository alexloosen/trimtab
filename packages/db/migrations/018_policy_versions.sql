-- The policy's versions (ADR 0018). The newest row is the active policy; older rows are its history.
-- Rows are never changed or removed: going back means activating an earlier source again, as a new row.
CREATE TABLE policy_versions (
  seq                bigserial PRIMARY KEY,
  policy_id          text NOT NULL,
  -- `<id>@<first 12 hex chars of the source's SHA-256>`, as the policy engine records it with decisions.
  version            text NOT NULL,
  source             text NOT NULL,
  reason             text NOT NULL,
  activated_by_type  text NOT NULL CHECK (activated_by_type IN ('agent', 'human', 'system')),
  activated_by_id    text NOT NULL,
  activated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE FUNCTION policy_versions_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'policy_versions is append-only: % is not allowed', TG_OP;
END;
$$;

CREATE TRIGGER policy_versions_no_update_delete
  BEFORE UPDATE OR DELETE ON policy_versions
  FOR EACH ROW EXECUTE FUNCTION policy_versions_append_only();
