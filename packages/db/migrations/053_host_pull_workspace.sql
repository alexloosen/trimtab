-- Allow host-mode runs (not only container-isolated runs) to pin a specific pull request commit
-- and base branch so reviewers inspect and implementers revise the exact PR head branch.
ALTER TABLE agent_runs
  DROP CONSTRAINT pinned_pull_requires_workspace,
  ADD CONSTRAINT pinned_pull_requires_workspace CHECK (
    workspace_pull IS NULL OR (workspace_repo IS NOT NULL AND workspace_branch IS NOT NULL)
  );
