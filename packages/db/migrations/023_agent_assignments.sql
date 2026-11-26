-- Which runtime and model each agent works with (ADR 0028): Claude Code, Codex CLI or Gemini CLI.
-- An agent without a row runs as its role file says. Changes are audited as agent.assigned.
CREATE TABLE agent_assignments (
  agent_id             text PRIMARY KEY REFERENCES agents (id),
  runtime              text NOT NULL CHECK (runtime IN ('claude-code', 'codex', 'gemini')),
  model                text,
  -- For runtimes that report tokens but no price; both or neither.
  input_usd_per_mtok   numeric(12, 4) CHECK (input_usd_per_mtok >= 0),
  output_usd_per_mtok  numeric(12, 4) CHECK (output_usd_per_mtok >= 0),
  assigned_by_type     text NOT NULL,
  assigned_by_id       text NOT NULL,
  assigned_at          timestamptz NOT NULL DEFAULT now(),
  CHECK ((input_usd_per_mtok IS NULL) = (output_usd_per_mtok IS NULL))
);

-- What a run ran on, fixed when it was requested, and the tokens it used.
ALTER TABLE agent_runs
  ADD COLUMN runtime text CHECK (runtime IN ('claude-code', 'codex', 'gemini')),
  ADD COLUMN model text,
  ADD COLUMN input_tokens bigint,
  ADD COLUMN output_tokens bigint;
