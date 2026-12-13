# 0046. Show concurrent work and release evidence together

Accepted, 2026-12-13

## Context

An interrupted managed planner remained the apparent owner when an external implementer was editing the same ticket. The case list only advanced on actions. A busy queue could push an older approval wait out of the latest hundred cases. Repeated polls could also fill the ten history slots with skips.

## Decision

Read all open external attempts, the latest non-skipped outcome and the most recent managed run in the case list query. Include cases with open runs beyond the normal page limit. One managed run per case is enforced by Postgres. Only the matching trigger supplies its stage. Return the workflow ID for the same server-side [execution link](0044-external-attempt-evidence.md) used on the case. Keep task text, run output and detailed evidence out of these summaries.

Use the same [presentation rules](../../apps/console/src/lib/case-progress.ts) for the case header and lists. Show open work, pending decisions and release evidence together. The case still loads detailed histories independently. Preserve the last actual outcome alongside the ten most recent terminal reports when repeated skips would displace it.

Use the [same merge test as claims](0045-external-step-claims.md) for a tracked PR. The release view selects the configured repository where applicable. Once CI reports a release, its PR owns that evidence. The claim still follows the specific publication action. Showing a merge changes no claim or delivery gate.

## Consequences

Three-second polling can briefly disagree across views. A managed run's latest persisted transition supplies its confirmation time. External time starts when Trimtab first receives the attempt. The console provisionally marks a running workflow overdue after four missed 15-second confirmations. Explicit waits have no such deadline. A lost connection to the API leaves a stale snapshot until access is denied or polling succeeds.

The contact warning writes nothing, grants no retry and leaves the attempt open. Reconciliation, reconnect behavior and failure notifications belong to 17.4. The summary query adds work per poll and the response can exceed 100 cases when many are active. Revisit pagination and indexing with measured deployment traffic.
