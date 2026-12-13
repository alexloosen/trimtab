-- Evidence belongs to the attempt that created it, even after retries or case history changes.
ALTER TABLE external_runs ADD COLUMN details jsonb;
ALTER TABLE actions ADD COLUMN external_run_id uuid REFERENCES external_runs(id) ON DELETE SET NULL,
    ADD CHECK (external_run_id IS NULL OR run_id IS NULL);
ALTER TABLE verification_artifacts ADD COLUMN external_run_id uuid REFERENCES external_runs(id) ON DELETE SET NULL,
    ADD CHECK (external_run_id IS NULL OR run_id IS NULL);
CREATE INDEX actions_external_run ON actions (external_run_id) WHERE external_run_id IS NOT NULL;
CREATE INDEX verification_external_run ON verification_artifacts (external_run_id) WHERE external_run_id IS NOT NULL;
