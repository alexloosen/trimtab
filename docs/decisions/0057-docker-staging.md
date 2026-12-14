# 0057 · Deploy one tested image to Docker staging

Accepted, 2026-12-14

## Context

The [CI and n8n contract](0042-pilot-boundaries.md) records independent release reports. We also need to exercise a real version switch, failed probe and incident recovery without production access or an organization-specific CI account.

## Decision

Provide an optional Docker Engine connector. The operator enrolls two existing full container IDs for one tenant, repository and staging environment. Use the existing Docker CLI with fixed commands. The connector checks labels, read-only roots, health probes and restart settings. It accepts no Docker arguments, credentials, scripts, tags or new images from a proposal. Reject duplicate action types when assembling the catalog.

The pinned CI reporter attests the tested candidate image and merged PR head. Bind that event to a fingerprint of both slots and the observed healthy baseline image. Require an unused candidate. A person approves the exact switch. For recovery a person must approve the original baseline digest and an incident linked to the case. Recheck release identity at proposal, approval and dispatch.

Record the real executor receipt, action ID, approver, delivery events and audit entries in one transaction. An unhealthy candidate means the switch happened and delivery failed. A healthy restored baseline proves rollback. Both the failed image and the restored image stay visible. The PR remains merged.

## Consequences

One server owns the installation. Use a dedicated staging engine and keep control of provisioning, image provenance, routing, mounts and probe quality with the operator. Switching incurs downtime. The connector supports one release per case, one pair at a time and no automatic retries. Re-enroll a fresh candidate for the next release. A timeout, failed restoration or lost receipt requires [operator reconciliation](../shared-setup.md#check-an-uncertain-action). It cannot certify delivery. Keep production credentials and the restricted project trial outside this environment.
