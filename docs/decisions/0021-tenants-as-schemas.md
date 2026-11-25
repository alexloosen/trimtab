# 0021. Tenants as Postgres schemas

Status: Accepted
Date: 2026-11-25

## Context

Phase 5 lets one installation serve several organizations or teams. Each needs its own agents, people, policy and audit log, and must never see another's. An auditor of one tenant has to verify that tenant's audit log on its own, without seeing anyone else's entries.

The roadmap first planned a tenant column on every table, with stores that take the tenant as an argument. That puts isolation into every one of some hundred queries: one missing `WHERE tenant_id = $1` is a leak, and row-level security would be needed to make such a slip harmless. It also leaves one hash chain shared by all tenants, so verifying one tenant's log means reading everyone's.

## Decision

- **Each tenant has a Postgres schema of its own** with every tenant table: `tenant_<id>`. The default tenant's schema is `public`, where a single-tenant installation always kept its data, so existing databases need no data migration.
- **A tenant's pool works in its schema only.** `createPool(url, { schema })` sets the connections' `search_path`, so unqualified table names resolve to that tenant's tables. Stores and services stay as they were: they get the tenant's pool and can't reach another tenant's tables by forgetting a filter.
- **Shared, installation-wide tables live in the schema `trimtab`**, with migrations of their own (`migrations/shared/`). For now that is the list of tenants; people keep an account per tenant ([ADR 0022](0022-people-and-agents-per-tenant.md)).
- **The `Installation`** (`packages/db`) holds the shared schema and one pool per tenant. `migrate()` brings the shared schema and every tenant up to date. `createTenant()` creates the schema, migrates it, registers the tenant and starts its audit log with `tenant.created`.
- **One audit chain per tenant.** It follows from the schemas: each has its own `audit_entries`, and the advisory locks that serialize writers include the schema (`hashtext(current_schema() || ':audit')`), as do the policy and per-agent locks. Anchors go to one file per tenant: the configured file for the default tenant, and the same name with the tenant's id beside it for the others (`audit-anchors.acme.jsonl`).
- **Tenant ids** are lower case letters, digits and `_`, starting with a letter. They name schemas, so they are checked before any SQL sees them.
- **CLI:** `tenant add` / `list`, and `--tenant <id>` on every command; the default tenant otherwise. `db migrate` migrates everything.

## Consequences

- Isolation doesn't depend on every query being right, and a tenant can be exported or dropped as one schema.
- Migrations run once per tenant, which is fine for the tens of tenants an installation is meant for, not for thousands.
- Each tenant pool holds its own connections; with many tenants the pool size has to come down (`InstallationOptions.poolSize`).
- Reports across tenants for the installation's operator would need queries across schemas. None is planned; reports are per tenant.
- The server serves every tenant since [ADR 0022](0022-people-and-agents-per-tenant.md).
