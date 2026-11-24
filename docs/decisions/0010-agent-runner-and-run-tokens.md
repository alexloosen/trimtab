# 0010. Trimtab starts agents itself, each run with its own token

Status: Accepted (implemented in phase 2, work package 6)
Date: 2026-11-24

## Context

In phase 1b an agent was started by hand with a long-lived token. A pipeline needs Trimtab to start the right agent at the right time, with the right instructions, and to know what each run did and cost. Long-lived tokens that sit in environment variables are also the weakest part of the identity model.

## Decision

- An **agent runner** in the server starts Claude Code headless (`claude -p`, as proven in phase 1b) for one role and one case at a time.
- **Role definitions live in the repository:** `agents/roles/<role>.md` holds the instructions; the role's tools come from its capabilities in the policy (ADR 0007), its Claude Code permissions from the runner (MCP tools only, plus file editing in its worktree for `implementer`).
- **Run tokens:** for each run the runner issues a token bound to the agent, the case and the run, valid until the run ends or after a timeout, whichever comes first. The run's MCP configuration carries it; nothing is written to disk. Proposals with a run token are only accepted for that run's case.
- **Worktrees:** the implementer works in its own git worktree of the demo repository, with no credentials in it. Its changes leave only through `git.push`, which the GitHub connector carries out with Trimtab's credentials.
- Every run is recorded (`agent_runs`: role, case, prompt, start, end, outcome, model usage) and audited (`agent.run_started`, `agent.run_finished`).
- One run per case at a time; a queue per role limits concurrency.

**As built.**
- Claude Code runs with `--print --restricted --strict-mcp-config`. `--restricted` removes the tools that run code or fetch from the web unless the role names them, ignores settings files (a repository can't widen its own agent's permissions) and keeps file tools inside the working directory. A role's front matter lists its built-in tools (`tools`) and the permission rules for them (`allow`, e.g. `Bash(git commit:*)`); in print mode everything else is denied. The implementer may edit files and use git to commit, nothing else; the reviewer may read and use git to compare.
- The run token (`ttr_…`) reaches Claude Code only as the environment variable `TRIMTAB_RUN_TOKEN`, which its MCP configuration references; it is never an argument or a file. The agent process inherits a short list of variables (path, profile, Claude Code's own authentication), so the database URL and Trimtab's GitHub and SMTP credentials stay with the server.
- A run token works only while its run is running and before `TRIMTAB_RUN_TIMEOUT_MINUTES` plus a minute have passed. Proposals with it must be for the run's case (checked in the proposal's transaction); reading other cases and opening cases are refused. Actions remember their run (`actions.run_id`).
- Runs wait in a queue in the database; `TRIMTAB_RUN_CONCURRENCY` runs are in progress at once, one per case. `TRIMTAB_RUN_MAX_USD` caps each run's model cost (`--max-budget-usd`). Approvers start and stop runs on the case page. A run past its time limit is stopped as `timed_out`; runs whose server stopped are `interrupted` at the next start.
- Roles that write code work in a worktree of Trimtab's working copy on the branch `agent/tt-<n>`, so later runs on the case continue it. The worktree is created from the remote's default branch (fetched with Trimtab's token) and removed when the run ends; commits stay on the branch, uncommitted changes are lost. Commits are authored as `<role> (Trimtab agent)`.
- Every run is audited as `agent.run_requested` (by the person, with a hash of the task), `agent.run_started` and `agent.run_finished` (by `system:runner`, with status, cost, turns and a hash of the result).
- Not yet: running tests in the worktree (it would mean running the repository's code on the host; that waits for containers), and resuming a run's Claude Code session.

## Consequences

- No long-lived agent token is needed for pipeline agents; tokens registered by admins remain for agents run elsewhere.
- Claude Code is a dependency of the server host. The runner is a strategy, so the Claude Agent SDK or another agent can be added behind the same interface.
- Isolation is git worktrees on the host (open decision 2 in the architecture doc). Shell access for running tests is restricted by permission rules, which is not a sandbox; containers come before any production use.
