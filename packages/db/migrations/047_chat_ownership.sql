-- Keep legacy claims for the upgrade record. They never authorized proof of ownership.
ALTER TABLE users
  ADD COLUMN verified_slack_id text,
  ADD COLUMN verified_teams_id text;
CREATE UNIQUE INDEX users_verified_slack ON users (verified_slack_id);
CREATE UNIQUE INDEX users_verified_teams ON users (lower(verified_teams_id));

-- One challenge per account and channel. Logout and offboarding revoke pending proof.
CREATE TABLE chat_link_challenges (
  id uuid PRIMARY KEY,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel IN ('slack','teams')),
  session_hash char(64) NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
  code_hash char(64) UNIQUE NOT NULL,
  expires_at timestamptz NOT NULL,
  external_id text,
  UNIQUE (user_id, channel)
);
CREATE INDEX chat_link_session ON chat_link_challenges (session_hash);
