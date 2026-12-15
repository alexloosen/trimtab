# 0061. Bind operator commands to one claimed attempt

Accepted, 2026-12-15. Extends [0045](0045-external-step-claims.md), [0059](0059-case-oversight.md) and [0060](0060-poll-selection.md).

## Context

A durable hold prevents another grant. An operator might also need to stop a worker already running elsewhere. The same reporter can own several simultaneous jobs, and a delayed stop can arrive after a later attempt takes over. A source label can disappear and reappear with identical text while an approval is pending.

## Decision

A winning claim can opt into cooperative stops or a versioned source lock. These capabilities are scoped to that attempt. A person with project approval rights asks the internal Trimtab agent to propose a command. The target comes from the grant. The regular policy, budget, approvals, project restrictions and halt checks apply. Direct proposals, edits and shadow approval are disabled for these action types.

The internal connector records permission to collect a command, with the original action as the idempotency key. The reporter pulls commands using its existing authenticated channel. Trimtab never calls a URL supplied by an operator or a report. A worker acknowledges receipt and confirms only once work has stopped or the conditional release has succeeded. An attempt can close the stop window in its last report before handing off to another process. A stop racing that handoff and a conditional repair racing a new source observation serialize on the attempt. Claim and hold changes also serialize on the case.

A source must guarantee conditional removal of the exact reviewed lock, including its non-reusable version and its binding to the ticket and worker. The worker must first acknowledge the command, then apply a conditional write with the action ID as the idempotency key. A version mismatch leaves the replacement in place. A fresh read followed by an unconditional delete would still have a race. Sources without this guarantee keep manual repair.

## Consequences

The activation record and the worker outcome are independent. Delivery can be delayed indefinitely. A missing receipt leaves the outcome unknown. A terminal report or administrator check ends outstanding stop delivery without creating a worker confirmation. An uncertain lock repair keeps the hold in place until the reporter reconciles the result. Resume is a separate operator decision, and an earlier grant stays consumed.

Existing deployments must review their policy before using the new commands. Existing workers continue reporting without a control channel. The server cannot independently attest that a remote worker exited, that a source honors conditional writes or that a nonparticipating scheduler respects a hold.
