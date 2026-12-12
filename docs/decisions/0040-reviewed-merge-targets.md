# 0040 · Reviewed merge targets and independent evidence

Accepted, 2026-12-12

## Context

A case may have multiple pull requests. A previously reviewed PR can change before approval, during a queue delay or while a merge request is in flight. A tool report and a GitHub App check have different authors.

## Decision

Migration 034 adds a review target to deterministic triggers and a unique proposal trigger ID to actions. New reviews carry repository, number, base and head. Dispatch requires an open PR on that case with matching approval. It looks up prior proposals by trigger or exact target. A trigger missing trustworthy identity is skipped with a reason. Request a fresh review to continue. Historical records are unchanged.

Decision and execution check the pin independently. The GitHub connector checks base and head before making a draft ready and sends the expected SHA with the merge. The PR store only changes its observed head on an observation. A late review remains an event. Review comments and agent reports cannot provide independent approval.

For repositories in `TRIMTAB_PROTECTED_MERGES`, use the configured GitHub App ID for each named check and require a formal approval from an allowed reviewer other than the PR author. Check the same commit at approval and execution. Missing live evidence blocks protected merges, including policy auto-approval. A 422 fallback to a comment has no formal verdict.

## Consequences

Installations must choose trusted app IDs and independent accounts outside the agent's control and retain GitHub branch protection. The base is checked before the merge call. The GitHub request pins the head. Configure server-side branch rules to cover concurrent base changes. The pilot continues to use human merges on GitHub.

New clients must display and send the revision they reviewed. Existing unpinned merge requests need replacement. Existing plan reviews and audit entries are preserved. No production service or repository is configured by this change.
