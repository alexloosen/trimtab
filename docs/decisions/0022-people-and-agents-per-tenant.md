# 0022. People and agents per tenant

Status: Accepted
Date: 2026-11-25

## Context

Since [ADR 0021](0021-tenants-as-schemas.md), each tenant's data lives in a schema of its own, but the server still served the default tenant only. To serve several tenants, every request must find its tenant before anything is looked up, and an agent or a person of one tenant must never act in another.

The roadmap planned people with one account and a membership with a role per tenant. That means a shared table of people outside every tenant's schema, and role changes that belong to no tenant's audit log, although an auditor of a tenant wants exactly those changes in their log.

## Decision

- **A person has an account per tenant**, in that tenant's schema, as before. Roles, password changes and disabled accounts stay in the tenant's own audit log. Somebody working for two tenants has two accounts, possibly with different roles.
- **Tokens name their tenant.** Agent, run and session tokens of a tenant other than the default one carry its id after the prefix (`tt_acme.<random>`); the default tenant's keep their old form. The id is no secret, and it lets the server pick the tenant before it looks the token up, which then happens in that tenant's schema only. A token that names one tenant can't be found in another.
- **Browsers name the tenant in a header.** The console sends `x-trimtab-tenant` and holds one session cookie per tenant (`trimtab_session`, `trimtab_session.<id>`). A request counts as logged in only if the cookie for the named tenant holds a session token of that same tenant. Logging in names the tenant; an unknown tenant gets the same answer as a wrong password, so the login doesn't reveal which tenants exist. `GET /api/auth/tenants` lists only the tenants whose sessions the browser holds, for the console's tenant switcher.
- **One set of services per tenant.** `TenantServices` builds a tenant's services from its pool on first use. Every route takes the caller's services (`servicesOf(request)`), never a fixed set, so a route can't serve another tenant's data. MCP works the same way, through the agent's token.
- **Other tenants are simulated until they are configured.** Until a tenant has a configuration of its own ([ADR 0023](0023-configuration-per-tenant.md)), tenants other than the default one get the simulated connectors only, no agent runner, no pipeline and no mail. No tenant can act with the default tenant's GitHub token or mailbox. Their executor, breakers and anchoring run, with an anchor file per tenant.
- **Creating a tenant and its first admin** stays a CLI task (`tenant add`, then `--tenant <id> user add`). `tenant add` also activates the policy file as the tenant's first policy.

## Consequences

- An isolation test signs in to one tenant and calls every API route with the other tenant's ids. Nothing of the other tenant may appear in an answer, and its audit log must stay unchanged.
- A person who works in several tenants logs in to each once; the console then switches between them without asking again.
- Notifications and approvals by mail work in a tenant once its mailbox is configured (ADR 0023).
