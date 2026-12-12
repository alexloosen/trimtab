CREATE TABLE action_followups (
  action_id uuid NOT NULL REFERENCES actions(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  kind text NOT NULL CHECK (kind IN ('approval_mail', 'artifacts')),
  recipient text NOT NULL,
  failures integer NOT NULL DEFAULT 1,
  retry_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
  PRIMARY KEY (action_id, revision, kind, recipient)
);
