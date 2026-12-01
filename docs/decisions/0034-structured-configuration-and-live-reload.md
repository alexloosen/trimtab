# 0034. Structured configuration API and per-tenant live reload

Status: Accepted (extends 0023, 0029, 0031, 0033)
Date: 2026-12-01

## Context

Console configuration (ADR 0031) stored settings as raw environment-variable overlays (`TRIMTAB_*`), required `${VARIABLE}` indirection for n8n secrets, and applied changes only after restarting the whole server process (ADR 0033). In practice this created four problems:

- **Mixed installation and tenant config:** `loadConfig()` validated default-tenant settings from raw `process.env` before reading Postgres, so splitting a configuration across `.env` and the console could crash startup.
- **Process-wide restarts:** A single tenant admin saving an email or n8n change interrupted running agents across all tenants, left the Setup page showing stale runtime state until restart, and did not work under `npm run dev`.
- **Host isolation leaks:** Tenant-editable settings included host binary paths (`TRIMTAB_*_COMMAND`) and `TRIMTAB_WORKSPACE_DIR`, and non-default tenant launchers could inherit host LLM logins.
- **Testing only after restart:** Connection checks ran only against already-live connectors, forcing admins to save blindly, restart, and only then discover a wrong host or password.

## Decision

- **Split installation and tenant configuration:** `loadInstallationConfig()` loads only host-wide settings (database, network, cookies, anchors, secret key) before touching Postgres. Host binary paths and workspace directories are no longer editable through tenant console settings, and non-default tenant launchers authenticate strictly with their own API keys (`allowHostAuth: false`).
- **Structured configuration facade (`/api/config/*`):** `ConfigService` exposes typed, product-oriented configuration sections (`mail`, `github`, `n8n`, `runtimes`, `pipeline`, `roles`, `system`) backed by the encrypted `settings` table. Explicit `TRIMTAB_*_ENABLED=off` flags let admins disable env-backed integrations from the console, and `TRIMTAB_N8N_SECRET` / `TRIMTAB_N8N_TOKEN` allow direct encrypted n8n secrets without `${VARIABLE}` indirection (while keeping `${VARIABLE}` support for YAML files).
- **Dry-run connection tests (`POST /api/config/:section/test`):** Admins can test SMTP, IMAP, GitHub, and n8n using form inputs merged with stored secrets before saving.
- **Per-tenant live reload:** `buildApp` accepts an async `loadTenantOptions(tenantId)` loader. Saving settings validates the next configuration, persists and audits `setting.changed`, stops and closes only the affected tenant's background workers, swaps its `Services` atomically in `TenantServices`, and restarts its workers—with zero impact on other tenants. Newly created tenants load with full settings support on first access. Process restart (`POST /api/server/restart`) is restricted to default-tenant admins for installation updates.

## Consequences

- Configuration changes take effect immediately in both production and `npm run dev`, without interrupting other tenants.
- The console can present clean, domain-oriented configuration forms instead of environment-variable names and raw YAML overlays.
- Reloading a tenant cancels any in-flight agent runs of that specific tenant (recorded as `interrupted`), which is isolated to that tenant.
- CLI commands (`pipeline check`, `demo mail`, `demo inbox`, and DB commands) read stored console settings by default (with `--files-only` to inspect files alone), eliminating CLI/server drift.
