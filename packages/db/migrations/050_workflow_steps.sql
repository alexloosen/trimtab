-- Store the selected node and its public label only. Workflow definitions stay in n8n.
CREATE TABLE workflow_steps (
  id uuid PRIMARY KEY,
  workflow_id text NOT NULL,
  node_id text NOT NULL,
  reporter_id text NOT NULL REFERENCES agents(id),
  mapping jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('draft', 'tested', 'active', 'disconnected')),
  version integer NOT NULL DEFAULT 1,
  tested_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT statement_timestamp()
);

CREATE UNIQUE INDEX workflow_step_current ON workflow_steps(workflow_id, node_id)
  WHERE status <> 'disconnected';

-- Bind evidence to a specific activation. Reconnecting never inherits an old enforcement badge.
CREATE TABLE workflow_step_runs (
  run_id uuid PRIMARY KEY REFERENCES external_runs(id) ON DELETE CASCADE,
  link_id uuid NOT NULL REFERENCES workflow_steps(id),
  link_version integer NOT NULL
);
CREATE INDEX workflow_step_evidence ON workflow_step_runs(link_id, link_version);
