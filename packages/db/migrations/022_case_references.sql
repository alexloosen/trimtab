-- A case can stand for something in another system, e.g. a ticket: its reference there opens that
-- case again instead of a new one, so one ticket's triage, pull request and revisions share a case.
-- The link takes people from the case to the ticket.
ALTER TABLE cases
  ADD COLUMN external_ref text,
  ADD COLUMN url text;
CREATE UNIQUE INDEX cases_external_ref ON cases (external_ref) WHERE external_ref IS NOT NULL;
