# 0054. Reconcile the original attempt and retry follow-up work separately

Accepted, 2026-12-14. Extends [0041](0041-operational-safety.md), [0024](0024-n8n-connector.md) and [0047](0047-workflow-recovery.md).

## Context

A remote system can accept a request before the worker loses the reply or Postgres refuses the completion transaction. A second failure window starts after a decision commits but before the worker sends a notice or indexes an artifact. Repeating the original action could duplicate a real effect.

## Decision

Keep the installation lock. Record the connector, effect ID (the action UUID) and attempt ID (UUID plus attempt number) on dispatch. After an interrupted claim, only a known simulation returning to the simulated outbox can execute again. Recovery preserves the original real attempt and checks for evidence without writing to the provider. A changed connector cannot attest to its predecessor's request.

| Effect | Evidence accepted automatically |
| --- | --- |
| Sent mail or retraction | Outgoing message filed in this case under the action's Message-ID |
| GitHub pull request | Record opened by this action for the same case, repository, head and base |
| GitHub issue or PR comment | One exact body and action marker on the expected issue, verified against the authenticated account |
| Policy activation or restoration | Policy history entry linked to this action |
| Guided n8n write | Test ledger receipt locked against completion for this action |
| Other real operations, including Git push, merge, draft changes and arbitrary webhooks | No automatic confirmation. Check the original provider. A branch name or webhook timeout proves too little. |

With no proof, record a failed attempt requiring reconciliation. An authorized administrator can record an observation and a short evidence note once for that attempt. Keep the failed status and original diagnostic. A human observation supplies neither an execution result nor permission to run a pipeline. The guided ledger has a separate stopped-workflow check. After a failed external step, a replacement needs a later revision, a stopped worker and no unresolved effect.

Check for an identical executing or unconfirmed write in the same case before dispatching a real action, even if a second copy already has approval. Equality covers type, target and payload. The comparison cannot identify semantically equivalent requests submitted with changed fields or under different cases. The original effect ID remains the provider's key. A failed undo stays blocked until absence is verified.

Insert recoverable work in the transaction that creates the need for it. Store one job per action revision, kind and recipient. A worker claims it with a five-minute lease, checks the current revision, recipient and gates, then acknowledges only its own lease. A held review defers a notice without spending a retry. Retry failed work after 1, 2, 4 and 8 minutes. After five failures retain the warning. Keep webhook URLs, mail contents and approval codes out of jobs. A chat job pins the destination by hash. A retry of an approval email replaces the previous code.

A Wait node resume can start additional work. Advance the reader and consume its secret URL in one transaction **before** dispatch. Record the attempt and any known outcome. A workflow with a missing callback reads its original action by ID.

## Consequences

The design favors an explicit unresolved action over a duplicate delivery. A provider exception may require investigation even when the request never arrived. A crash after reserving a resume can lose the callback. A notice can arrive twice if delivery succeeded but acknowledgment failed. Prepare recipients for duplicate notices and keep the external executor idempotent by action ID. Neither a notice nor its failure changes the action decision.
