# 0026. Cases for things in other systems

Status: Accepted
Date: 2026-11-25

[ADR 0052](0052-project-access.md) scopes ticket references by repository for project-bound work. Unbound cases keep the original tenant-wide behavior.

## Context

A case is what actions and decisions belong to. So far a case was opened per customer mail, per policy change, or by hand. A pipeline that works on tickets ([ADR 0024](0024-n8n-connector.md)) touches one ticket many times: its triage, the implementation's pull request, every revision. Each workflow run opened a case of its own, so an approver saw a ticket's history spread over several cases, and nothing in Trimtab led back to the ticket.

## Decision

- **A case can carry an external reference and a link.** `POST /api/cases` and the MCP tool `open_case` take an optional `externalRef` (e.g. `clickup:<task id>`) and `url` (http or https only, since the console shows it as a link). Migration 022 adds both, with the reference unique within a tenant.
- **Opening with a known reference returns that case.** The answer is `200` with the existing case instead of `201` with a new one; the title and link stay as they were, and nothing is written to the audit log. Opening is serialized per reference, so two workflow runs for the same ticket at once still share one case.
- **The reference is recorded** in the `case.opened` audit entry, with the link.

## Consequences

- Every workflow that works on a ticket opens "its" case the same way and needs no lookup of its own. The case page shows the ticket's whole history in Trimtab and links to it.
- The reference is only as good as the pipeline makes it: two pipelines naming the same ticket differently get two cases. The prefix (`clickup:`) keeps references of different systems apart.
- Answering `200` rather than `409` makes opening idempotent, which suits workflows that run again after a failure. A caller that needs to know can tell from the status code (REST) or `created` (MCP).
