-- Postmortems (phase 4, work package 5): a resolved incident is reviewed once its postmortem is
-- written. Like notes, the text lives here and the audit log keeps its hash.
ALTER TABLE incidents DROP CONSTRAINT incidents_status_check;
ALTER TABLE incidents ADD CONSTRAINT incidents_status_check CHECK (status IN ('open', 'contained', 'resolved', 'reviewed'));
ALTER TABLE incidents DROP CONSTRAINT incidents_check1;
ALTER TABLE incidents ADD CONSTRAINT incidents_resolved_complete CHECK ((status IN ('resolved', 'reviewed')) = (resolved_at IS NOT NULL));

DROP INDEX incidents_unresolved;
CREATE INDEX incidents_unresolved ON incidents (created_at) WHERE status IN ('open', 'contained');

CREATE TABLE incident_postmortems (
  incident_id      uuid PRIMARY KEY REFERENCES incidents (id),
  summary          text NOT NULL,
  impact           text NOT NULL,
  timeline         text NOT NULL,
  cause            text NOT NULL,
  helped           text NOT NULL,
  hurt             text NOT NULL,
  follow_ups       text NOT NULL,
  written_by_type  text NOT NULL,
  written_by_id    text NOT NULL,
  written_at       timestamptz NOT NULL DEFAULT now()
);
