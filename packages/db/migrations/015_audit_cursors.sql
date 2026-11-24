-- The pipeline engine and the circuit breakers both read the audit log past a cursor (ADR 0012,
-- ADR 0015), so the cursor table no longer belongs to pipelines. Pipeline cursors keep their ids.
ALTER TABLE pipeline_cursors RENAME TO audit_cursors;
ALTER TABLE audit_cursors RENAME COLUMN pipeline_id TO reader;
