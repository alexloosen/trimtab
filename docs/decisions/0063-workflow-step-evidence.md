# 0063. Verify coverage on the selected n8n step

Accepted, 2026-12-15

## Context

A workflow can report progress to Trimtab while a different branch still writes directly to a provider. A successful credential test says little about the next ticket. A parent can also have a newer draft beside the version processing work.

## Decision

Use an optional tenant-specific workflow reader. Its configured origin and API key stay on the server. It follows bounded, paginated GET requests, refuses redirects and projects a small set of metadata. Discovery never changes n8n. Use the published definition for an active workflow and the saved definition for an inactive one. Node type and operation suggest roles. A stable node ID is required for a mapping.

An administrator selects a node, reporter, ticket step and mode. The reporter tests the connection after wiring the helper. Only a matching source, parent and node can be tested. For a governed write the selected original node must be disabled and the action must have a real connector and a policy grant. Activation requires an administrator, the tested credential and the same parent fingerprint. Each new start rechecks the fingerprint. The saved version also protects concurrent activation, disconnection and start transactions.

Use the [shared ticket protocol](0062-shared-ticket-workers.md). Distinguish nodes in one execution by appending the connection ID to the execution key. Bind runs to the current activation transactionally. A mapped run can propose only one keyed write of its selected type. The action store checks this under the attempt lock. A retry of the original request can still recover its receipt. A grant requires the ordinary case hold and revision checks.

Report the evidence for the latest bound run. A report, a winning grant and a real executed action linked to its policy evaluation establish progressively stronger evidence. Testing alone grants no coverage. Neither an unbound report nor a previous activation can supply evidence.

## Consequences

Every mapped start adds a read dependency on n8n. Outages and parent edits block new starts. Rechecking an edited parent can retain the helper while requiring a fresh administrator activation. Drain existing work first. Disconnection does not cancel actions already proposed.

The evidence describes the path through Trimtab. The reporter supplies the parent execution ID. Discovery cannot prove that all callers obey a grant or that no other branch bypasses policy. Operators still review those paths and restrict who can call or edit the helpers. Direct clients and the field-mapping wizard remain independent of discovery.
