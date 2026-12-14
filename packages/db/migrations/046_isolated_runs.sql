-- A queued job keeps its deployment boundary and the PR revision that triggered it across restarts.
ALTER TABLE agent_runs
  ADD COLUMN isolated boolean NOT NULL DEFAULT false,
  ADD COLUMN workspace_pull jsonb,
  ADD CONSTRAINT isolated_run_uses_container CHECK (NOT isolated OR sandbox_mode = 'container'),
  ADD CONSTRAINT pinned_pull_requires_workspace CHECK (
    workspace_pull IS NULL OR (isolated AND workspace_repo IS NOT NULL AND workspace_branch IS NOT NULL)
  );
