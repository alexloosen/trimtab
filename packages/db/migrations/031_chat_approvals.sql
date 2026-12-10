-- Verified Slack and Microsoft Teams user identity mappings for interactive chat approvals (Phase 9.2).
ALTER TABLE users
  ADD COLUMN slack_user_id text,
  ADD COLUMN teams_user_id text;

CREATE UNIQUE INDEX users_slack_user_id_unique ON users (slack_user_id) WHERE slack_user_id IS NOT NULL;
CREATE UNIQUE INDEX users_teams_user_id_unique ON users (teams_user_id) WHERE teams_user_id IS NOT NULL;
