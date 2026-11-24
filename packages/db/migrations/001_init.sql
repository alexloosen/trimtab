CREATE TABLE cases (
  id          uuid PRIMARY KEY,
  title       text NOT NULL,
  source      text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE actions (
  id              uuid PRIMARY KEY,
  case_id         uuid NOT NULL REFERENCES cases (id),
  agent_id        text NOT NULL,
  type            text NOT NULL,
  target          jsonb NOT NULL,
  payload         jsonb NOT NULL,
  reason          text NOT NULL,
  compensation    jsonb,
  risk_tier       text CHECK (risk_tier IN ('T0', 'T1', 'T2', 'T3')),
  status          text NOT NULL CHECK (status IN (
                    'proposed', 'queued', 'approved', 'rejected',
                    'executing', 'executed', 'failed', 'compensated')),
  policy_version  text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX actions_case_id ON actions (case_id, created_at);
CREATE INDEX actions_status ON actions (status) WHERE status IN ('proposed', 'queued', 'approved', 'executing');

-- Append-only, hash-chained. seq is assigned by the application under an advisory lock,
-- because the hash of each entry includes its seq and its predecessor's hash.
-- No foreign keys: the log must stay readable whatever happens to the other tables.
CREATE TABLE audit_entries (
  seq             bigint PRIMARY KEY CHECK (seq > 0),
  id              uuid NOT NULL UNIQUE,
  occurred_at     timestamptz NOT NULL,
  actor_type      text NOT NULL CHECK (actor_type IN ('agent', 'human', 'system')),
  actor_id        text NOT NULL,
  event_type      text NOT NULL,
  subject_type    text NOT NULL,
  subject_id      text NOT NULL,
  case_id         uuid,
  policy_version  text,
  payload         jsonb NOT NULL,
  prev_hash       char(64) NOT NULL,
  hash            char(64) NOT NULL UNIQUE
);

CREATE INDEX audit_entries_case_id ON audit_entries (case_id, seq) WHERE case_id IS NOT NULL;
CREATE INDEX audit_entries_subject ON audit_entries (subject_type, subject_id, seq);

-- Guards against accidental changes. It does not stop the table owner, who can disable
-- triggers; the hash chain is what makes such changes visible.
CREATE FUNCTION audit_entries_append_only() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_entries is append-only: % is not allowed', TG_OP;
END;
$$;

CREATE TRIGGER audit_entries_no_update_delete
  BEFORE UPDATE OR DELETE ON audit_entries
  FOR EACH ROW EXECUTE FUNCTION audit_entries_append_only();

CREATE TRIGGER audit_entries_no_truncate
  BEFORE TRUNCATE ON audit_entries
  FOR EACH STATEMENT EXECUTE FUNCTION audit_entries_append_only();
