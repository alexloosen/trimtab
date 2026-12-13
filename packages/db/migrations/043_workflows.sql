CREATE TABLE workflow_connections (
  id uuid PRIMARY KEY,
  reporter_id text NOT NULL REFERENCES agents(id),
  mapping jsonb NOT NULL,
  last_probe timestamptz,
  executor_origin text,
  issue text,
  disconnected boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX workflow_name ON workflow_connections (reporter_id, lower(mapping->>'name'));

CREATE TABLE workflow_attempts (
  run_id uuid PRIMARY KEY REFERENCES external_runs(id) ON DELETE CASCADE,
  connection_id uuid NOT NULL REFERENCES workflow_connections(id),
  input jsonb NOT NULL,
  reconciled_at timestamptz,
  coverage text[] NOT NULL DEFAULT ARRAY['start']
);
CREATE INDEX workflow_connection_runs ON workflow_attempts(connection_id);
CREATE UNIQUE INDEX workflow_proposal ON actions(external_run_id) WHERE type = 'workflow.write';

-- The supplied executor writes only to this isolated ledger. The receipt is also
-- the evidence for a read-only recovery if the webhook response is lost.
CREATE TABLE workflow_receipts (
  action_id uuid PRIMARY KEY REFERENCES actions(id),
  recorded_at timestamptz NOT NULL DEFAULT statement_timestamp()
);
