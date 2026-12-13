# 0047. Reconcile attempts independently of notifications

Accepted, 2026-12-13

## Context

The worker could finish while its response was in transit. A scheduled poll could also select the ticket after it had been reopened for another request. A delayed branch that tags a ticket or mails the team can send the operator to the wrong revision. A callback can be lost after a successful external effect.

## Decision

Use a 15-second confirmation interval for running workers and show contact lost after 60 seconds. Declared waits have no heartbeat deadline. Console connectivity is independent. On reconnect the browser reads fresh resources. It never submits a write to recover a page.

Trimtab owns the in-console failure alert for governed worker attempts. The worker replays only the exact classified observation. It never infers failure from an unusable response. [Migration 042](../../packages/db/migrations/042_external_recovery.sql) computes which attempts have been superseded on every read. A new grant supersedes older revisions, a higher attempt supersedes an earlier one, and skipped polls do neither. Use this projection for current activity. Keep the original reports for history. Remove the competing failure tag and mail paths from the governed source workflows.

Treat an approval callback as a signal to read the outcome with the original registered credential. Only the original external proposer can retrieve that result. A dropped response can be recovered by action ID without resubmitting the proposal.

Silence cannot release a claim. A person with the admin role can confirm a stop without an effect using the reviewed sequence and a note describing the checks. Serialize the confirmation with new grants, reports and proposal attachments. Refuse when a linked action could still take effect. Preserve the last worker confirmation and audit the new human evidence separately. A new attempt needs a new request revision. Keep a claimed case and its assigned reference so deleting or reassigning it cannot erase repeat protection.

## Consequences

The operator must consult the console for failures. An abandoned attempt can block work until someone verifies the source. Ambiguous provider writes stay held for provider reconciliation. The [guided ledger](0048-guided-workflows.md) can prove whether its own failed execution has a receipt. A missing network response alone never provides this proof.
