# 0035. In-app policy editor and solo-admin activation

Status: Accepted (extends 0018, 0019)
Date: 2026-12-10

## Context

[ADR 0018](0018-policy-versions-in-the-database.md) moved the active policy into Postgres and [ADR 0019](0019-policy-changes-as-actions.md) made policy changes `T3` `policy.change` actions that wait for a second person to approve. In practice, two gaps blocked everyday setup and governance workflows:

- **Solo-admin deadlock:** When an organization has only one active admin (typical for solo operators, initial onboarding, and local deployments), proposing a `policy.change` in the console leaves the admin unable to approve their own change, forcing a fallback to the CLI (`trimtab policy activate`) or manual database edits.
- **Raw YAML friction:** Editing agent capabilities, rule precedence, target constraints, budgets, or circuit breakers required hand-editing raw YAML without visibility into all connector action types (built-in and configured n8n webhooks), target field schemas, or shadowed rules, and without warnings when a managed role had zero capabilities.

## Decision

- **Browser-safe bidirectional policy codec (`@trimtab/policy/codec`):** `packages/policy` exposes a Node-free subpath (`parsePolicyDraft`, `serializePolicy`, `applyPolicyDraft`, `validatePolicyDraft`, `shadowedRules`, `assertGuardsItsOwnChange`). `applyPolicyDraft` patches only modified sections (and individual changed agent entries) in place via `yaml` CST offsets so comments, untouched entries, and review diffs stay clean while guaranteeing round-trip equivalence with `parsePolicy`.
- **In-app structured Policy Editor and catalog endpoints:**
  - `GET /api/policy/catalog` returns all known action types from `ConnectorCatalog.specs()` (including configured n8n types) with descriptions, `readOnly`/`isUndo` flags, target schema field names, `managedRoleIds`, `activeAdminCount`, and `directActivationAllowed`.
  - `POST /api/policy/validate` (admin-only) checks YAML syntax, `assertGuardsItsOwnChange`, `shadowedRules`, and ungranted managed roles without mutating state.
  - The Console renders a structured editor (Agent Capabilities Matrix grouped by domain with inline target constraints, reorderable Rules & Tiers editor with shadowed-rule badges, structured Budgets/Breakers/Trust Ramp forms, bidirectional Raw YAML + live line diff) and surfaces missing-capability health banners on both **Policy** and **Agents → Permissions & Access** (with inline agent capability editing).
- **Solo-admin direct activation vs. multi-admin four-eyes:**
  - `POST /api/policy/activate` (admin-only, requiring `replaces` for optimistic concurrency and a non-empty `reason`) activates a validated policy directly and records `policy.activated` in the append-only audit log under `human:<admin>`, **only** when the tenant has at most one active admin (`activeAdminCount <= 1`) or `TRIMTAB_POLICY_DIRECT_ACTIVATE=on` is set in host/tenant configuration (`Config` / `<tenant>.yaml`).
  - When two or more active admins exist (and `TRIMTAB_POLICY_DIRECT_ACTIVATE` is off), `POST /api/policy/activate` refuses with `403 PermissionError` so multi-admin teams strictly retain [ADR 0019](0019-policy-changes-as-actions.md)'s four-eyes `T3` `policy.change` workflow. `TRIMTAB_POLICY_DIRECT_ACTIVATE` is intentionally excluded from console-mutable `/api/settings` so one admin cannot disable four-eyes from the browser.
- **1-click version rollback (`POST /api/policy/versions/:seq/rollback`):** Loads a historical policy version and routes through direct activation (solo-admin) or `T3` `policy.change` (multi-admin) with a pre-filled diff and `Rollback to version <seq>` reason.

## Consequences

- Solo operators and newly bootstrapped teams can configure agent capabilities, rules, budgets, and rollbacks completely in the Console without CLI access, while all activations remain immutable, versioned, and hash-chained in the audit log.
- As soon as a second active admin exists in a tenant, direct activation disables itself automatically and four-eyes governance takes over.
- Validation, self-change protection (`policy.change` stays `T3`, never auto-allowed), and shadowed-rule checks run identically in the browser and on the server through one shared implementation.
