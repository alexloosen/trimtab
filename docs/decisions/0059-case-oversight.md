# 0059. Read case milestones from the audit and hold new step claims

Accepted, 2026-12-14. Extends [0045](0045-external-step-claims.md) and [0046](0046-case-activity.md).

## Context

A busy case can have hundreds of confirmations between two decisions. A current snapshot hides earlier agents on the same execution. A feed of the last 50 audit entries can omit the decision that caused the work. An operator also needs to prevent an eligible ticket from starting the same step again without changing the source ticket.

## Decision

Derive a chronological view from the case's audit entries. Compare each external report with the preceding report for that attempt. Keep stage, agent and status transitions and omit skipped polls. Include human votes even without comments. Match steering notes and human PR feedback to stored, redacted content by case, subject and digest. Use the authenticated actor for personal filters. Keep the underlying audit intact and independently accessible.

Read managed controller presence from the active runner in the single-server installation. For a running external attempt, four missed confirmations mean contact was lost. Neither an absent controller nor a missing report proves the process stopped.

Accept a hold only on a case and step with a recorded grant. Serialize it with grants on the case row. Require the reviewed version, a reason and project approval rights. Persist the next version even after resumption and append the event in the same transaction. An otherwise eligible attempt on hold records a skip with stage `Held by operator` and returns `needs_reconciliation`. Existing clients already stop on this outcome.

## Consequences

The overview requests all milestones and initially displays the latest eight in working order. Repeated confirmations add audit history without inflating the response. Very long cases still require a scan of their relevant entries. The console can show feedback only while its matching content exists.

For cases without external reports, the console inserts direct proposals by their creation time, preserving audit sequence. This makes older submissions visible while leaving launch time and trigger unknown. Where reports exist, the list of recent attempts can be truncated. A missing link in that list is insufficient evidence to classify a proposal as direct.

A hold survives server restarts and later request revisions. It cannot revoke a grant, stop a process, cancel approved actions, change source labels or govern workers that bypass claims. A fresh request after resumption must still pass ownership, repeat protection and authorization checks. An unsupported stop stays with the source system.
