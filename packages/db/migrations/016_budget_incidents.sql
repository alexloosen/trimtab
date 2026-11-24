-- An exhausted budget (ADR 0016) opens incidents too, e.g. the pipeline's daily cost limit.
ALTER TABLE incidents DROP CONSTRAINT incidents_trigger_kind_check;
ALTER TABLE incidents ADD CONSTRAINT incidents_trigger_kind_check CHECK (trigger_kind IN ('person', 'breaker', 'budget'));
