-- Comments Trimtab posted itself (pr.comment) are part of a pull request's conversation too, e.g. the
-- reviewer agent's review that the release agent reads; they are marked so nobody mistakes them for a person's.
ALTER TABLE pull_request_events ADD COLUMN from_trimtab boolean NOT NULL DEFAULT false;
