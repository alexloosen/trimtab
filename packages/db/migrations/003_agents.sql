CREATE TABLE agents (
  id                text PRIMARY KEY CHECK (id ~ '^[a-z0-9][a-z0-9._-]{0,99}$'),
  description       text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused')),
  -- SHA-256 of the bearer token; the token itself is never stored.
  token_hash        char(64) UNIQUE,
  token_created_at  timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT agents_token_complete CHECK ((token_hash IS NULL) = (token_created_at IS NULL))
);

-- Agents that proposed actions before registration existed are adopted without a token;
-- `trimtab agent rotate <id>` gives them one. Their adoption has no audit entry, because
-- the hash chain can only be extended by the application.
INSERT INTO agents (id, description)
SELECT DISTINCT agent_id, 'Adopted by migration 003' FROM actions
ON CONFLICT DO NOTHING;

ALTER TABLE actions
  ADD CONSTRAINT actions_agent_fk FOREIGN KEY (agent_id) REFERENCES agents (id);
