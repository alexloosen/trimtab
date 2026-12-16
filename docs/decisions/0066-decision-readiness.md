# 0066 · Separate queued proposals from decisions ready for a person

Accepted · 2026-12-16

## Context

The inbox listed every queued action. A reviewer could still be working on the PR, and submitting feedback could leave the merge available for approval. Native GitHub actions and a workflow waiting for a signed callback use different representations of the same decision.

## Decision

Keep the durable action states. Compute a hold from current evidence for a queued action. Use that assessment for the inbox, case counts, next decision and approval notifications. Recheck at approval and before merging. An execution receipt can establish a completed merge before the watcher catches up. The case retains held proposals and the reason. The console also filters out decisions belonging to another approver.

A change request applies to a particular case, repository, PR and commit. Native merges also pin the base, workflow merges the source branch. Store the human verdict and settle matching queued actions through the audited rejection path in **one transaction**. A workflow receives revision instructions on the original action. Suppress the extra pipeline rework trigger for that verdict. Without a waiting workflow, the native path uses the PR review and the configured pipeline. A plain comment leaves the decision alone.

Migration 052 projects outstanding changes from structured human reviews and human workflow rejections with revision instructions. Automated verdicts remain separate. A later automated approval on the same commit cannot erase a human request. A new commit needs its own review under the configured policy.

## Consequences

The database keeps the original actions, votes, reviews and callbacks. No review is inferred from free text or a successful agent exit. GitHub may accept feedback on a self-authored PR only as a conversation comment. Trimtab still records a new change request with the commit. Earlier untyped comments require an explicit choice.

A provider call and a local transaction cannot commit atomically. Review the provider if a submission fails after publishing feedback. A local change request cannot recall an in-flight merge. The workflow retains its [one-shot callback and outcome lookup](0054-effect-recovery.md).
