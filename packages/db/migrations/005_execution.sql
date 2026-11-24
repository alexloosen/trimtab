ALTER TABLE actions
  ADD COLUMN execution_started_at  timestamptz,
  ADD COLUMN execution_finished_at timestamptz,
  ADD COLUMN execution_attempts    integer NOT NULL DEFAULT 0,
  -- What the connector returned (executed) or why it failed (failed).
  ADD COLUMN execution_result      jsonb,
  ADD COLUMN execution_error       text;

CREATE INDEX actions_executable ON actions (updated_at) WHERE status IN ('approved', 'executing');

-- What the simulated outbox connector "did". One entry per action, so a retried execution
-- can't record an effect twice.
CREATE TABLE outbox (
  action_id    uuid PRIMARY KEY REFERENCES actions (id),
  case_id      uuid NOT NULL REFERENCES cases (id),
  connector    text NOT NULL,
  type         text NOT NULL,
  target       jsonb NOT NULL,
  payload      jsonb NOT NULL,
  summary      text NOT NULL,
  recorded_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX outbox_recent ON outbox (recorded_at DESC);
