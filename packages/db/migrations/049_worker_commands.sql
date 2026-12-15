-- Only a winning claim can opt its own attempt into cooperative control.
CREATE TABLE external_worker_controls (
  run_id uuid PRIMARY KEY REFERENCES external_runs(id) ON DELETE CASCADE,
  can_stop boolean NOT NULL,
  lock_label text,
  source_version integer CHECK (source_version > 0),
  source_labels text[],
  observed_at timestamptz
);

-- The action authorizes delivery. Acknowledgement and outcome require separate receipts.
CREATE TABLE worker_commands (
  action_id uuid PRIMARY KEY REFERENCES actions(id),
  run_id uuid NOT NULL REFERENCES external_worker_controls(run_id),
  kind text NOT NULL CHECK (kind IN ('stop', 'release_lock')),
  version integer,
  label text,
  state text NOT NULL CHECK (state IN ('requested', 'acknowledged', 'confirmed', 'declined', 'unconfirmed')),
  changed_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  CHECK ((kind = 'release_lock') = (version IS NOT NULL AND label IS NOT NULL))
);
CREATE INDEX worker_commands_attempt ON worker_commands(run_id, kind, changed_at DESC);
CREATE UNIQUE INDEX worker_commands_pending ON worker_commands(run_id) WHERE state IN ('requested', 'acknowledged');
