# 0053. Keep sensitive content out of permanent evidence

Accepted, 2026-12-14. Extends [0011](0011-human-decisions-outside-the-console.md) and [0052](0052-project-access.md).

## Context

An audit entry outlives a case. The same text can arrive through mail, a proposal, a human edit, a tool or a connector. Copying it into every event makes one accidental disclosure permanent. Meanwhile a reviewer needs exact executable input, and changing a reference can attach work to the wrong ticket.

## Decision

Use the [shared scanner](../../packages/core/src/guardrails.ts) for new records. Filter narrative fields before storing them. Reject unsafe identifiers and evidence paths. Apply policy to the original action and retain filtered input for a guardrail denial. Restricted deployments enforce denial of recognized credential and personal data patterns across action types, reject screenshots and stream only server status. Process output can cross chunk boundaries.

Use SHA-256 over canonical JSON to bind new proposals and edits to their stored content and connector outcomes. Hash run text as UTF-8. Filter event payloads before sealing. Preserve the chain format and historical entries. The console reads current details from the authorized action and understands older events with embedded results.

Show recipients and data categories before connecting. Apply export filters before calculating the report hash. Keep database recovery complete, including settings encrypted under the key that was active when the backup was taken.

## Consequences

The original and latest action remain reviewable. After several edits, an intermediate body can only be verified if a separate copy exists. The audit entry retains the editor, revision, policy version, before and after hashes and filtered comment. This changes the event payloads described in [0011](0011-human-decisions-outside-the-console.md). Existing entries are never rewritten.

Detection is limited to recognizable patterns. The installation still contains operational identifiers, addresses, review text and potentially sensitive historical data. Hashes are evidence of equality and can be guessed for low-entropy inputs. Use the [handling guide](../data-handling.md) for retention, provider approval, exports and key rotation.
