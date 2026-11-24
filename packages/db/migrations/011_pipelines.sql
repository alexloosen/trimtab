-- The pipeline engine (ADR 0012) reads the audit log past a cursor and turns matching events into
-- triggers: which rule fired for which event, and whether it started a run or why not.
CREATE TABLE pipeline_cursors (
  pipeline_id  text PRIMARY KEY,
  -- The last audit entry the engine has read.
  last_seq     bigint NOT NULL,
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE pipeline_triggers (
  id                uuid PRIMARY KEY,
  case_id           uuid NOT NULL REFERENCES cases (id),
  pipeline_version  text NOT NULL,
  rule              text NOT NULL,
  stage             text NOT NULL,
  agent_id          text NOT NULL,
  task              text NOT NULL,
  event             text NOT NULL,
  event_seq         bigint NOT NULL,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'started', 'skipped')),
  reason            text,
  run_id            uuid REFERENCES agent_runs (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- An event fires each rule at most once, also if the engine reads it twice.
  UNIQUE (event_seq, rule)
);

CREATE INDEX pipeline_triggers_case ON pipeline_triggers (case_id, created_at);
CREATE INDEX pipeline_triggers_pending ON pipeline_triggers (created_at) WHERE status = 'pending';

-- An approver can pause a case's pipeline; paused cases start no runs.
ALTER TABLE cases
  ADD COLUMN pipeline_paused_at timestamptz,
  ADD COLUMN pipeline_paused_by_type text,
  ADD COLUMN pipeline_paused_by_id text;

-- Which pipeline rule started a run; null for runs a person started.
ALTER TABLE agent_runs
  ADD COLUMN pipeline_version text,
  ADD COLUMN trigger_rule text;
