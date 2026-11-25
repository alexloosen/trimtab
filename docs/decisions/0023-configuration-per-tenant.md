# 0023. Configuration per tenant

Status: Accepted
Date: 2026-11-25

## Context

Since [ADR 0022](0022-people-and-agents-per-tenant.md), the server serves every tenant, but only the default tenant has connectors, a mailbox, agent runs and a pipeline: the others simulate everything. A tenant that runs for real needs its own mailbox, its own GitHub token and repositories, its own runner limits and pipeline, and its own first policy. One tenant's credentials must never serve another.

## Decision

- **A tenant's configuration is a file**, `tenants/<id>.yaml` (`TRIMTAB_TENANTS_DIR`), with the names of the environment settings for what a tenant has of its own: its policy file, IMAP and SMTP, sender, GitHub, the runner and the pipeline. Using the same names means the same validation, the same documentation in `.env.example`, and nothing new for whoever knows the environment settings. `tenants/example.yaml.example` shows the format; tenant files belong to an installation and are ignored by git.
- **Secrets are references.** A setting ending in `_PASSWORD` or `_TOKEN` must be written as `${VARIABLE}`, and the server reads that variable from its environment. A secret written into the file, or a reference to a variable that isn't set, stops the server with the file and setting named.
- **Nothing tenant-specific is inherited.** A tenant gets the installation settings from the environment (database, host and port, cookies, anchoring, console, public URL) and the rest only from its file. A setting the file leaves out is off for that tenant, even if the default tenant has it, so a tenant never works with the default tenant's GitHub token or mailbox. Installation settings in a tenant file, and unknown ones, are refused. A tenant's working copies and run directories default to `data/tenants/<id>/`, and its pipeline is off unless its file turns it on.
- **The default tenant keeps the environment**, so existing setups need no file.
- **Every tenant is built the same way.** The server builds a setup per tenant (connectors, mailer, runner, roles, pipeline, mail and pull request watchers), and `buildApp` starts and stops each tenant's background jobs together. A tenant without a file runs simulated, as before. On start, a tenant without a policy gets its policy file as the first version, and the log says per tenant what is real and what is off.
- **The CLI follows the tenant.** With `--tenant`, commands that read files use that tenant's configuration: `policy status`, `propose`, `activate`, `check`, `pipeline check`, `demo mail` and `demo inbox`.

## Consequences

- Tenants can run fully for real side by side in one process, each with its own credentials.
- A changed tenant file, or a new tenant, takes effect when the server restarts; the policy itself still changes at runtime (ADR 0018).
- The process environment holds every tenant's secrets; isolating them further (e.g. a secrets manager per tenant) is left for when an installation needs it.
