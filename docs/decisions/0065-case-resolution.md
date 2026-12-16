# 0065 · Verify answered requests before closing a case

Accepted · 2026-12-16

## Context

A feature request can end with instructions for a feature that already exists. The same reply action also asks for missing information. A completed comment, a review tag and a completed run each describe a different event. None proves the request is resolved. A caller can also lose the response to a successful write.

## Decision

Keep case status, observed ticket status and running steps independent. A new structured `already_implemented` feature reply may lead to one automatic `clickup.triage.close` proposal by Trimtab. An approver can review a previous reply and explicitly request the same operation. Both paths require a real comment receipt and the current source ticket. Never infer intent from comment text.

Use the executed reply as the durable input for the existing executor follow-up loop. While the case is locked, check the request revision, most recent work, source observation and outstanding effects. Reserve the case through the close action itself. Granting new work takes a conflicting parent lock. A unique index bounds automatic proposals per reply. A refusal requires a new human review.

The dedicated n8n workflow reads the list's closed status and ticket version, checks them again before updating ClickUp and supports read-only reconciliation. Only a terminal read for this target and revision can close the case. The execution store records the verified action, case transition and audit entries together. No network call holds a database lock.

## Consequences

The [integration contract](../reference.md#answered-feature-requests) is opt-in. The worker and executor must agree on the source list and version format. Rollout can start with queued closures. A changed, ambiguous or unreachable ticket may need an operator. ClickUp reads and writes are separate calls. A simultaneous provider edit between them remains possible. A later check can flag a discrepancy, and an approver can explicitly reopen the case with a higher revision.

The console animates only current running reports. The operator can pause movement locally without holding work. Observations display their age. Opening a list does not poll ClickUp for each row.
