-- Record whether each agent run executed on the host or inside an isolated container sandbox (Phase 8.1, ADR 0036).
ALTER TABLE agent_runs
  ADD COLUMN sandbox_mode text NOT NULL DEFAULT 'host' CHECK (sandbox_mode IN ('host', 'container'));
