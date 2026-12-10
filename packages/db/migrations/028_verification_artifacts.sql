-- Structured verification artifacts (test/lint/typecheck results, diff stats, screenshots, preview URLs) per case/run (Phase 8.2).
CREATE TABLE verification_artifacts (
  id                uuid PRIMARY KEY,
  case_id           uuid NOT NULL REFERENCES cases (id) ON DELETE CASCADE,
  run_id            uuid REFERENCES agent_runs (id) ON DELETE SET NULL,
  recorded_by_type  text NOT NULL,
  recorded_by_id    text NOT NULL,
  kind              text NOT NULL CHECK (kind IN ('checks', 'diff', 'preview', 'screenshot')),
  status            text NOT NULL CHECK (status IN ('passed', 'failed', 'info')),
  summary           text NOT NULL,
  head_sha          text,
  touched_paths     text[] NOT NULL DEFAULT '{}',
  checks            jsonb NOT NULL DEFAULT '[]'::jsonb,
  diff_stats        jsonb,
  preview_url       text,
  screenshots       jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX verification_artifacts_case ON verification_artifacts (case_id, created_at DESC);
