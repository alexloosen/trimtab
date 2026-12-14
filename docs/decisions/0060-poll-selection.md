# 0060. Let a scheduler look past blocked tickets

Accepted, 2026-12-14. Extends [0045](0045-external-step-claims.md) and [0059](0059-case-oversight.md).

## Context

A scheduler picks the oldest open ticket every five minutes. A hold, an unfinished attempt or a completed request can leave that ticket at the front indefinitely. Claiming every ticket to find the next one would create unrelated cases and attach one workflow execution to multiple tickets.

## Decision

Let the registered reporter submit an ordered, bounded list of references and request revisions for one step. Look up cases in the same project used when opening work. Return only the reporter and the first eligible position, or no position. The selector has no side effects. Keep the existing locked claim as the sole authority to start. A race ends the poll safely.

Accept a bounded observation of the scheduler, worker and ticket selection rules with a claim. Record it on the initial audit event. Continuing reports describe changing stages and measurements. An observation can explain why a ticket was selected without establishing the identity of a requester or granting permission. Never use these fields in policy or ownership checks.

Project agent proposals and the original attempt reference from audit history. This replaces the earlier fallback for mixed cases. An execution link uses the configured origin and validated identifiers. A later executor cannot identify the original scheduler.

## Consequences

There is one extra API call per nonempty poll. No audit entry or ticket history is created by a preview. The case can explain the last grant but cannot infer that the scheduler is still enabled, that a label is unchanged, or that another scheduler participates. An unavailable or incompatible API ends the poll before starting work.

Existing clients can continue directly to a claim. Existing attempts keep their original history. Reconcile any earlier writes without claims before activating a scheduler. There is no automatic conversion of past publications into grants.
