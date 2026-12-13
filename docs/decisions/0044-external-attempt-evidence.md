# 0044. Bind evidence to an external attempt when it is created

Accepted, 2026-12-13

## Context

One case may have a nightly failure, a triage retry and multiple revisions of a PR. Choosing the most recent attempt would silently move evidence between runs. Treating every worker failure as a failed check would also give a sign-in error a role in verification policy.

## Decision

Return the attempt UUID on the existing [report endpoint](../reference.md#external-run-reports). Accept it as an optional foreign key on a new action or verification. Inside the transaction that creates the record, lock the attempt for share and require the same case, active status and authenticated external reporter. Include the link in that record's audit event. A report alone supplies no verification or decision.

Keep bounded optional measurements in the snapshot. Scan summaries before shortening them or writing to either store. Derive a source link from the tenant's configured n8n origin and validated identifiers. No caller-supplied execution URL enters the case.

## Consequences

Older clients can keep sending snapshots without measurements or links. A retry gets a new attempt ID. No backfill guesses historical associations. An external worker can confirm progress during a blocking call, then hand the reporting sequence back to its workflow. Measured zero cost stays distinct from a missing cost. External estimates do not affect managed-run budgets.

An idle check by one worker cannot prevent duplicate work across independent executions. That requires the separate claim in [17.2a](../development-plan.md#milestone-a--see-work-as-it-happens).
