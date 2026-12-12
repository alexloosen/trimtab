ALTER TABLE sessions ADD COLUMN identity_hash text;
CREATE TABLE login_assertions (
  nonce_hash text PRIMARY KEY,
  expires_at timestamptz NOT NULL
);
