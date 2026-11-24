-- Agents Trimtab starts itself, each run with its own token (ADR 0010).
CREATE TABLE agent_runs (
  id                uuid PRIMARY KEY,
  case_id           uuid NOT NULL REFERENCES cases (id),
  agent_id          text NOT NULL REFERENCES agents (id),
  task              text NOT NULL,
  status            text NOT NULL DEFAULT 'queued'
                      CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'timed_out', 'cancelled', 'interrupted')),
  started_by_type   text NOT NULL,
  started_by_id     text NOT NULL,
  workspace_repo    text,
  workspace_branch  text,
  -- SHA-256 of the run token. Only accepted while the run is running and before it expires.
  token_hash        text UNIQUE,
  token_expires_at  timestamptz,
  session_id        text,
  result            text,
  error             text,
  cost_usd          numeric(12, 4),
  turns             integer,
  created_at        timestamptz NOT NULL DEFAULT now(),
  started_at        timestamptz,
  finished_at       timestamptz,
  CHECK ((workspace_repo IS NULL) = (workspace_branch IS NULL))
);

-- One run per case at a time: two agents writing to the same case would talk past each other.
CREATE UNIQUE INDEX agent_runs_one_active_per_case ON agent_runs (case_id) WHERE status IN ('queued', 'running');
CREATE INDEX agent_runs_case ON agent_runs (case_id, created_at);
CREATE INDEX agent_runs_queued ON agent_runs (created_at) WHERE status = 'queued';

-- Which run proposed an action; null for agents run outside Trimtab.
ALTER TABLE actions ADD COLUMN run_id uuid REFERENCES agent_runs (id);
