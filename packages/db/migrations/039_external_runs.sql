-- One snapshot per observed attempt. Earlier confirmations stay in the audit log.
CREATE TABLE external_runs (
  id                 uuid PRIMARY KEY,
  case_id            uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  reporter_id        text NOT NULL REFERENCES agents(id),
  execution_id       text NOT NULL,
  attempt            integer NOT NULL CHECK (attempt > 0),
  sequence           integer NOT NULL CHECK (sequence > 0),
  status             text NOT NULL CHECK (status IN ('running', 'waiting', 'succeeded', 'failed', 'cancelled', 'skipped')),
  reported_agent     text,
  stage              text,
  skip_reason        text,
  started_at         timestamptz,
  last_confirmed_at  timestamptz NOT NULL,
  UNIQUE (execution_id, attempt),
  CHECK ((status = 'skipped') = (skip_reason IS NOT NULL)),
  CHECK (status <> 'skipped' OR reported_agent IS NULL),
  CHECK (status = 'skipped' OR started_at IS NOT NULL)
);

CREATE INDEX external_runs_recent ON external_runs (case_id, last_confirmed_at DESC);
CREATE INDEX external_runs_active ON external_runs (case_id) WHERE status IN ('running', 'waiting');
