# 0045. Reserve a workflow step once per request revision

Accepted, 2026-12-13

## Context

An approved ticket can remain visible after its pull request merges. An idle worker and a unique case still allow another execution to start the same implementation. The review that led to the merge can even belong to a different attempt.

## Decision

Keep [observation](0043-external-run-reports.md) passive. A participating workflow explicitly [claims a step](../reference.md#external-step-claims) using its registered agent token. The key is the tenant, case, step and source request revision. Execution IDs identify attempts. They cannot distinguish a new business request from a poll of the old one.

[Migration 041](../../packages/db/migrations/041_external_step_claims.sql) adds immutable claim fields to the attempt. Lock the case before the execution so even two first claims serialize. Read the prior grant under a shared lock, decide and save sequence 1 plus its `external_run.reported` audit entry in one transaction. A partial unique index admits one start per key. A competing execution records a standalone skip. Replays never issue another start.

For implementation, follow the [attempt's publication action](0044-external-attempt-evidence.md) to the exact PR it opened. Require real execution and either a watched merge or a real merge receipt for the same case, repository and PR number. This covers a later review revision while the watcher or ticket closure is delayed. No claim writes a merge, check, approval or delivery event.

## Consequences

The source owns a stable, increasing revision number and controls who may advance it. The ticket integration uses a dedicated field because tags, timestamps and open status also change during ordinary processing. A later request goes through the same proposal and approval path. There is no inferred claim for historical reports. Reconcile existing work before enabling claims.

If a grant response is lost, the workflow may have stopped before starting the agent. We accept the risk of a blocked step to avoid starting it twice. Silence never releases a claim. Recovery and delayed notifications remain in [17.4](../development-plan.md#milestone-a--see-work-as-it-happens). Other kinds of completion evidence are deferred until another workflow needs them.
