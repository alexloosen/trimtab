-- Kill switches (ADR 0014). One row per switch, written when it is first used; the audit log keeps
-- the history. 'halt' stops everything; 'pipeline' stops the pipeline from starting runs.
CREATE TABLE switches (
  name             text PRIMARY KEY CHECK (name IN ('halt', 'pipeline')),
  engaged          boolean NOT NULL,
  reason           text,
  changed_by_type  text NOT NULL,
  changed_by_id    text NOT NULL,
  changed_at       timestamptz NOT NULL DEFAULT now()
);

-- Why an agent was paused, shown wherever the agent is.
ALTER TABLE agents ADD COLUMN paused_reason text;
