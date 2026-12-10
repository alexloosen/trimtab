-- Versioned shared project context packs injected into managed agent runs (Phase 8.4).
CREATE TABLE context_packs (
  id               uuid PRIMARY KEY,
  name             text NOT NULL,
  repo             text,
  version          integer NOT NULL CHECK (version >= 1),
  sha256           text NOT NULL,
  description      text NOT NULL DEFAULT '',
  content          text NOT NULL,
  active           boolean NOT NULL DEFAULT true,
  created_by_type  text NOT NULL,
  created_by_id    text NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (name, version)
);

CREATE INDEX context_packs_active ON context_packs (name) WHERE active;

ALTER TABLE agent_runs
  ADD COLUMN context_versions jsonb NOT NULL DEFAULT '[]'::jsonb;
