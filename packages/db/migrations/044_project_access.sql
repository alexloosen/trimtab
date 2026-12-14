-- Unbound cases remain tenant-wide. An external ticket can have the same key in two projects.
ALTER TABLE cases ADD COLUMN repository text;
DROP INDEX cases_external_ref;
CREATE UNIQUE INDEX cases_external_ref ON cases (repository, external_ref)
  NULLS NOT DISTINCT WHERE external_ref IS NOT NULL;
CREATE INDEX cases_repository ON cases (repository) WHERE repository IS NOT NULL;
CREATE INDEX audit_case_repository ON audit_entries ((payload->>'repository'))
  WHERE event_type = 'case.opened' AND payload ? 'repository';

-- A configured quorum must survive a restart and a later relaxation of the deployment settings.
ALTER TABLE actions
  ADD COLUMN requires_two boolean NOT NULL DEFAULT false,
  ADD COLUMN first_approval_by text REFERENCES users(id),
  ADD CHECK (requires_two OR first_approval_by IS NULL);
