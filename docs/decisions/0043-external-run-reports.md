# 0043. Observe external runs on a case

Accepted, 2026-12-13

## Context

The same ticket can pass through several n8n executions and managed roles. A case lookup, a proposal and an approval each leave open the question of whether a worker started. The last managed run can be an interrupted planner even while an external implementer is editing.

## Decision

Accept [full snapshots](../pipeline.md#report-external-activity) from a registered agent token. The token selects the tenant and reporter. A reported agent is an optional label, with no identity or permissions attached. A managed run token cannot speak for an external workflow.

Within a tenant, the first report binds an execution ID to one case and one reporter. Use a separate ID for concurrent work. Attempts of an execution are sequential. A higher attempt may start after a terminal outcome. Each attempt starts at sequence 1. Later snapshots may skip sequence numbers. This lets a worker confirm its current step even if a progress update was lost. Repeated and older observations leave the confirmation time unchanged.

Migration 039 keeps a snapshot per attempt in `external_runs`. A transaction takes an advisory lock per tenant and execution, including the first concurrent start, and writes the snapshot and `external_run.reported` audit entry together. The server timestamps receipt. Only bounded identifiers and stage labels enter this contract. Reject detected sensitive values before storage because redacting an identifier could combine unrelated work.

## Consequences

The case polls every three seconds for all active attempts and ten recent outcomes. Timeline retains every accepted change. A skip can stand alone without a start or agent. The case header ignores skips when selecting activity.

Reports create no managed runs, pipeline triggers, verification facts, release evidence or decisions. A reporter can describe an outcome but cannot prove a merge or reserve a step. An operator must check the source before retrying uncertain work. [ADR 0044](0044-external-attempt-evidence.md) extends the contract with measurements and links to separately created evidence. Lost contact detection and claims across execution IDs remain in [Phase 17](../development-plan.md#milestone-a--see-work-as-it-happens).
