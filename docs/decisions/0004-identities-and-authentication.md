# 0004. Local accounts with sessions for humans, tokens for agents

Status: Accepted (agents implemented; human accounts follow in phase 1b, work package 3)
Date: 2026-11-24

## Context

Since phase 1a, agents name themselves in the request body and the one human who decides is configured through `TRIMTAB_OPERATOR`. That contradicts the core promise: the audit log records actors nobody authenticated. Phase 1b must make every recorded actor an authenticated one.

Target customers run on premises, often with Microsoft Entra ID or Keycloak, but a first installation must work without any identity provider.

## Decision

**Agents** are registered entities (`agents` table: id, description, status). Each gets an API token, shown once at creation (`trimtab agent add <id>`), stored only as a SHA-256 hash. Requests from agents carry `Authorization: Bearer <token>`; the agent id recorded in the log comes from the token. The `agentId` body field goes away. A paused agent's token is refused, which is the first step towards the kill switch.

**Humans** have local accounts (`users` table: id, display name, role, password hash). Passwords are hashed with Node's built-in `scrypt`. Logging in creates a server-side session (`sessions` table) referenced by an `HttpOnly`, `SameSite=Strict` cookie. State-changing requests additionally require a custom header, as defence in depth against CSRF. Accounts are created with `trimtab user add <id> --role <role>`.

**Roles:**
- `admin`: everything, including managing users and agents.
- `approver`: decides queued actions.
- `auditor`: reads everything, decides nothing.

Every route declares the role it needs. Logins, logouts, failed logins and account changes are audited.

`TRIMTAB_OPERATOR` is removed.

## Consequences

- Every actor in the audit log is authenticated, and agents can no longer impersonate each other.
- No external dependency for the first installation. Single sign-on via OIDC is added later behind the same session model; local accounts stay as break-glass access.
- Tokens are bearer secrets: whoever holds one acts as that agent. Rotation (`trimtab agent rotate`) and expiry are part of the design from the start.
