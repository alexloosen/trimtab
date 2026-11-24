# 0006. Executor with connectors; a simulated outbox comes first

Status: Accepted (implemented in phase 1b, work package 4)
Date: 2026-11-24

## Context

Since phase 1a, approved actions stay approved: nothing executes them. Phase 1b's goal is that an action runs only after approval, which needs an executor. Real connectors (IMAP/SMTP, GitHub) belong to phase 2, but the execution path, its states and its audit trail should be right before any real effect is at stake.

## Decision

- A **connector** implements one or more action types: an input schema per type, `execute(action)` returning a result, and optionally `compensate(action)`. Connectors are registered in a catalog; the catalog also generates the MCP tools (ADR 0005).
- An **executor** in the server process picks up approved actions (`SELECT … FOR UPDATE SKIP LOCKED`), moves them through `executing` to `executed` or `failed`, and stores the result. Each transition is audited.
- The first connector is a **simulated outbox**: it implements the action types of the reference pipeline and records what would have happened (the mail that would have been sent, the branch that would have been pushed) in an `outbox` table, shown in the console.
- Execution is at-least-once. Connectors must be idempotent, keyed by the action id.

## Consequences

- The whole loop from proposal to effect can be built, tested and demonstrated without touching real systems.
- Swapping the outbox for a real connector later changes one registration, not the executor.
- A crash between the effect and recording it can repeat the effect; idempotency keys at the target system are the connector's job.
