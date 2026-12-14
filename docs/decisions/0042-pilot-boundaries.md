# 0042 · Pilot controls and release evidence

Provisional, 2026-12-12

[ADR 0052](0052-project-access.md) supersedes the interim restrictions on shared projects and dual-signature operations for tenants configured with repository grants. The remaining pilot limits still apply.

[ADR 0056](0056-chat-ownership.md) selects the gateway boundary and adds account verification for tenants that allow chat. [ADR 0057](0057-docker-staging.md) adds an optional Docker Engine deployment path alongside signed n8n workflows. Both require separate qualification in the intended environment.

## Context

The trial organization has yet to select an identity provider, model endpoint or deployment service. Personal installations use local credentials and may finish at merge. The pilot allows draft PRs and human GitHub merges only.

## Decision

Expose opt-in installation settings. Keep the signing key with an identity gateway. Require its Ed25519 assertion to attest MFA and a mapped stable subject. Sessions are bound to the public key and tenant mapping. The gateway replaces password login and disables external decision channels, unverified chat linking and the single-admin policy exception. The existing tenant role remains authoritative.

Strict runner mode uses a digest-pinned image with a numeric non-root user and an isolated snapshot of one commit. No host model credentials or shared Git directories cross the boundary. The image and its dedicated internal network must provide the approved runtime, model gateway and MCP access. [ADR 0055](0055-isolated-runs.md) adds PR revision selection and a verified transfer for a proposed push.

A release feed pins a separate CI agent credential, project and environment per tenant. A successful CI test identifies the exact merged source head and immutable artifact. Ordered evidence advances a single release per case. Deployment actions are human-authorized staging operations using existing signed n8n webhooks. CI reports the actual outcome independently. A failed deployment blocks reporting and may record a distinct restored digest against a linked incident.

## Consequences

Require one permission boundary per tenant until per-repository authorization covers every read, export and write. A policy change needs an independent approver. An agent proposal plus one approval represents one human signature. Keep dual-signature operations disabled. No production deployment authority is provisioned. The gateway and n8n integrations are fixture contracts pending organizational review. See the [runbook](../pilot-runbook.md) for limitations and acceptance evidence.
