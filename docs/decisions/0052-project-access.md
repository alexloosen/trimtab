# 0052. Bind project access and approval votes to the work

Accepted, 2026-12-14. Extends [0042](0042-pilot-boundaries.md) and [0039](0039-action-revisions.md).

## Context

Tenant roles alone expose all cases to every auditor. A ticket reference can be reused by two projects. A proposed target can change during review. A person who proposes or edits a critical change must remain independent of its approval. A pilot may also require two human approvals for a particular action type.

## Decision

The deployment owner selects restricted tenants with `TRIMTAB_PROJECT_ACCESS`. Intersect grants with current account roles. Reserve tenant-wide administration, policy decisions and aggregate exports for named tenant administrators. Use one repository per agent credential. Keep direct policy activation disabled even with one administrator. The [access matrix](../pilot-runbook.md#authority) records the pilot's allowed operations.

Bind a case when it opens and audit the repository. Scope ticket retries to that repository. Filter work lists before ranking or limiting. Resolve individual actions, runs and pull requests through their stored parent. The same service authorizes REST and MCP. A route without an explicit project boundary requires tenant-wide permission. Keep the installation's existing policy, operator access, shared controls, numbering and append-only chain per tenant.

Store the two-person requirement on the proposed action. Deployment rules can strengthen an outstanding decision. A policy denial takes precedence. Serialize votes with the action lock and require the current revision. Record the first approval transactionally without releasing the action. Recheck both voters' roles and grants, reject duplicate approvals and replace a vote whose owner lost access. Amendments clear the vote. The audit log retains both the earlier vote and the subsequent amendment. Only final approval wakes the executor.

## Consequences

Existing installations retain their behavior without project configuration. Earlier cases stay unbound because a historical target or title cannot safely establish ownership. Startup checks for missing grants against current cases and recorded openings. Retire a project by keeping its repository entry with empty grants.

The [offline recovery check](0051-offline-recovery.md) includes the case repository, the two-person requirement and the first voter. It omits the new fields when they have only migration defaults so manifests made before migration 044 still verify. Operators must retain the deployment grants separately from the database backup.

The tenant still shares infrastructure and its administrators remain trusted across repositories. Global case and audit sequence numbers can reveal gaps. Use separate tenants for independent policies or audit custody. Deployment grants need a service restart. Restrict provider tokens, isolated workspaces and external services separately. No production integration is enabled by these grants.
