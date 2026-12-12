# 0039 · Action revisions

Accepted, 2026-12-12

## Context

An approver may open a notification or leave the console running while another person edits the proposal. A plan review could previously follow the action ID across edits and disappear from the gate on long cases.

## Decision

Migration 033 numbers existing proposals at one. Every accepted amendment advances that number. The decision transaction compares the presented revision after locking the action. Console requests, mail codes and chat buttons refer to the displayed revision. A reviewer supplies both `planActionId` and `planRevision`. Only executed reviews of the same case, plan and revision count. An indexed lookup is independent of case length. The amendment audit event supplies the new review trigger.

## Consequences

Refresh old decision links in the console. Historical mail codes and reviews without a revision stay unbound. Request a fresh review for any pending plan without a matching verdict. Existing audit entries stay untouched. Decisions for a superseded revision conflict even if the current plan has since passed review.
