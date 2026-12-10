-- Structured external & Git artifacts linked to a case for persistent traceability (Phase 7.8).
CREATE TABLE case_artifacts (
  id          uuid PRIMARY KEY,
  case_id     uuid NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('ticket', 'repo', 'branch', 'pull_request', 'commit', 'review', 'link')),
  label       text NOT NULL,
  url         text,
  meta        jsonb NOT NULL DEFAULT '{}'::jsonb,
  source      text NOT NULL DEFAULT 'action',
  action_id   uuid REFERENCES actions (id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (case_id, kind, label)
);

CREATE INDEX case_artifacts_case ON case_artifacts (case_id, created_at);
