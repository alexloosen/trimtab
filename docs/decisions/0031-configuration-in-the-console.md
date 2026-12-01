# 0031. Configuration in the console, over the environment

Status: Accepted (extends 0023, 0029)
Date: 2026-12-01

## Context

The setup page (ADR 0029) shows what a tenant is connected to, but changing any of it still meant editing `.env`, a tenant's YAML file, the n8n file, the pipeline file or a role file on the server. For a team that runs Trimtab day to day, that is the part that needs an operator with shell access.

Two things make it more than a form: secrets (SMTP and IMAP passwords, the GitHub token, n8n's shared secret) must not end up readable in the database, and a configuration that doesn't load must not take the server down at its next start.

## Decision

- **Settings live per tenant in the database** (`settings`, migration 024), under three kinds of keys: the environment names of a tenant's settings (`TRIMTAB_SMTP_HOST`), variables that files refer to as `${NAME}` (`var:ACME_N8N_SECRET`), and documents that replace files (`doc:n8n`, `doc:pipeline`, `doc:role:<id>`). Installation settings (database, port, cookies, anchoring) stay in the environment, since they are needed before the database is.
- **The console goes over the files.** At startup a tenant is assembled as before (the environment for the default tenant, its YAML file for the others) and what was set in the console goes over it; a role set in the console replaces the file of the same id, and the pipeline and n8n types replace their files. Removing a setting in the console hands it back to the environment or the file. A tenant without a file but with console settings runs for real.
- **Secrets are encrypted** with AES-256-GCM under `TRIMTAB_SECRET_KEY`, a key from the environment that the database never sees, and bound to their tenant and key, so a copied value can't be moved to another setting. Without a key, secrets can't be set in the console and stay in the environment. They are never returned by the API; the audit log records that a secret changed, not its value. Long documents are audited by their hash.
- **Nothing is saved that the server couldn't start with.** Saving assembles the tenant exactly as the next start would, including parsing the n8n types, roles and pipeline and resolving every `${NAME}`, and refuses the change with the reason if that fails. Each change is audited as `setting.changed` in the same transaction.
- **Changes apply on restart.** The running services keep what they were built with; the setup page says when changes wait for a restart. Rebuilding a tenant's connectors, watchers and agent runner while it runs would stop running agents and needs its own design.
- Only admins read and change settings (`GET`/`PUT /api/settings`); everyone logged in still sees the setup page without them.

## Consequences

- A team installs Trimtab, creates the first admin (ADR 0030) and connects mail, GitHub, n8n and its roles from the console; files remain for those who keep configuration in version control.
- Losing `TRIMTAB_SECRET_KEY` makes the secrets set in the console unreadable, and the server refuses to start until the key is back or the secrets are removed. The guide says to keep a copy apart from database backups.
- The CLI's checks (`policy check`, `pipeline check`) still read the files, not what was set in the console.
- Applying changes needs a restart, which a service manager does in seconds; applying them live is a later step.
