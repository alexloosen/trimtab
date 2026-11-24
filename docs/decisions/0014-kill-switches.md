# 0014. Kill switches: agent, pipeline, everything

Status: Accepted (implemented in phase 3, work package 1)
Date: 2026-11-24

## Context

Phase 2 can already stop things, but only partly. Pausing an agent refuses its tokens, yet its approved actions still execute, and a run in progress keeps working until its next tool call fails. A case's pipeline can be paused, but not the pipeline as a whole. Nothing stops everything at once. When an agent misbehaves at machine speed, a person needs one switch per scope that stops all effects in that scope at once, also when the console is unreachable.

## Decision

Three switches, each audited with who flipped it and why (a reason is required):

- **Agent.** Pausing an agent refuses its tokens (as today). It also stops its runs in progress (recorded as `cancelled`, by whoever paused it) and holds its approved actions: the executor skips actions of paused agents until the agent is resumed. Queued actions stay queued; a person can still reject them.
- **Pipeline.** The pipeline as a whole can be paused, in addition to single cases. While it is paused, rules still fire and are recorded as skipped ("the pipeline is paused"), so nothing is lost silently, but no run starts.
- **Everything ("halt").** A global halt stops every run in progress, starts no new ones, and lets the executor execute nothing. Agents can still read, and proposals are still recorded and rated, but nothing is approved automatically: whatever the policy would allow is queued instead. Resuming does not replay anything; the queue shows what waits.

The state lives in the database (a `switches` table), so every server process and the CLI see the same state. The console shows a halt as a banner on every page. Admins flip the switches in the console, and anyone with database access can use the CLI (`trimtab halt --reason`, `trimtab resume`), which is the way in when the console is down. Approvers may pause agents and pipelines; only admins may halt everything.

**As built.** Switch state is a `switches` table with one row per switch; the executor's claim, the proposal transaction, the runner and the pipeline engine each read it where they decide, so the switches hold across server processes. A halt also cancels queued runs, so nothing starts by itself after resuming. Stopped runs are recorded as `cancelled` with the switch's reason as their error.

## Consequences

- One click stops all effects of an agent, including what was approved before the problem became visible.
- A halt turns Trimtab into a pure recorder until a person resumes it. That is the point: the cost of a halt is delay, never a lost or duplicated effect.
- The circuit breaker (ADR 0015) uses the same switches, so stopping automatically and stopping by hand behave alike.
