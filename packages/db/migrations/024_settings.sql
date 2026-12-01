-- Configuration set in the console (ADR 0031), over what the environment or the tenant's file says.
-- Keys: environment setting names (TRIMTAB_SMTP_HOST), variables secrets refer to (var:ACME_TOKEN),
-- and documents (doc:n8n, doc:pipeline, doc:role:<id>). Secrets are stored encrypted only, with a key
-- the database never sees; changes are audited as setting.changed, secrets without their value.
CREATE TABLE settings (
  key              text PRIMARY KEY CHECK (key ~ '^(TRIMTAB_[A-Z0-9_]+|var:[A-Z_][A-Z0-9_]*|doc:(n8n|pipeline|role:[a-z0-9][a-z0-9._-]*))$'),
  value            text,
  -- AES-256-GCM: 12-byte nonce, 16-byte tag, ciphertext.
  encrypted        bytea,
  changed_by_type  text NOT NULL,
  changed_by_id    text NOT NULL,
  changed_at       timestamptz NOT NULL DEFAULT now(),
  CHECK ((value IS NULL) <> (encrypted IS NULL))
);
