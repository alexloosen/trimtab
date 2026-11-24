-- Incidents (ADR 0015): something went wrong, opened by a person or a circuit breaker, followed until
-- it is resolved. Notes are text people write, so they live here and the audit log keeps a hash.
CREATE TABLE incidents (
  id                uuid PRIMARY KEY,
  number            bigserial UNIQUE,
  title             text NOT NULL,
  summary           text NOT NULL DEFAULT '',
  status            text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'contained', 'resolved')),
  -- Who noticed: a person, or a breaker rule of the policy (package 3).
  trigger_kind      text NOT NULL CHECK (trigger_kind IN ('person', 'breaker')),
  trigger_rule      text,
  agent_id          text REFERENCES agents (id),
  -- The kill switch the incident flipped, if any (ADR 0014); resolving can release it.
  switch_kind       text CHECK (switch_kind IN ('agent', 'pipeline', 'halt')),
  opened_by_type    text NOT NULL,
  opened_by_id      text NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  contained_at      timestamptz,
  resolved_at       timestamptz,
  resolved_by_type  text,
  resolved_by_id    text,
  resolution        text,
  CHECK (switch_kind <> 'agent' OR agent_id IS NOT NULL),
  CHECK ((status = 'resolved') = (resolved_at IS NOT NULL))
);

CREATE INDEX incidents_unresolved ON incidents (created_at) WHERE status <> 'resolved';

-- What an incident is about: cases, actions and agent runs.
CREATE TABLE incident_links (
  incident_id   uuid NOT NULL REFERENCES incidents (id),
  subject_type  text NOT NULL CHECK (subject_type IN ('case', 'action', 'run')),
  subject_id    uuid NOT NULL,
  PRIMARY KEY (incident_id, subject_type, subject_id)
);

CREATE TABLE incident_notes (
  id           uuid PRIMARY KEY,
  incident_id  uuid NOT NULL REFERENCES incidents (id),
  author_type  text NOT NULL,
  author_id    text NOT NULL,
  text         text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX incident_notes_incident ON incident_notes (incident_id, created_at);
