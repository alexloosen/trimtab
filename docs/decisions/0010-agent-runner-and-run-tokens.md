# 0010. Trimtab starts agents itself, each run with its own token

Status: Proposed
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

## Consequences

- No long-lived agent token is needed for pipeline agents; tokens registered by admins remain for agents run elsewhere.
- Claude Code is a dependency of the server host. The runner is a strategy, so the Claude Agent SDK or another agent can be added behind the same interface.
- Isolation is git worktrees on the host (open decision 2 in the architecture doc). Shell access for running tests is restricted by permission rules, which is not a sandbox; containers come before any production use.
