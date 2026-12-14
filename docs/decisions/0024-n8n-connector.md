# 0024. The n8n connector

Status: Accepted
Date: 2026-11-25

[ADR 0054](0054-effect-recovery.md) supersedes the original retry and callback assumptions. A real request can finish without a local receipt. A resume is attempted at most once and the workflow can recover its outcome by polling.

## Context

Many teams already run agent pipelines on n8n: workflows that call a model, then write to a ticket system, a chat or GitHub with credentials stored in n8n. Phase 5 puts such a pipeline under Trimtab's governance without rebuilding it. Its external effects have to become actions, rated by the tenant's policy and approved where it says so. The workflows have to wait for the outcome without polling. And Trimtab must not get the pipeline's credentials, nor be made to call arbitrary addresses.

## Decision

- **A tenant declares its own action types** in a file that `TRIMTAB_N8N_FILE` names (in the tenant's file or, for the default tenant, the environment). Each type has a description, JSON schemas for target and payload (both of type object), the webhook that carries it out, and optionally an undo webhook. The file also names the n8n instance (`baseUrl`) and a shared secret, written as a `${VARIABLE}` reference ([ADR 0023](0023-configuration-per-tenant.md)). The types join the tenant's catalog: proposals are validated against their schemas, the policy rates them like any other, and an undo webhook makes a type undoable ([ADR 0017](0017-compensations-and-rollback.md)), so it can stay at T1.
- **The `N8nConnector`** (`packages/connectors`) carries out an approved action by posting it to its webhook: event, action id, type, target, payload, case, and the decision (who decided, as `human:<id>` or `system:policy-engine`, and their comment, which can answer what the agent asked). The body is signed with HMAC-SHA256 of the shared secret in `x-trimtab-signature` (`sha256=<hex>`, as GitHub signs its webhooks), and the action id doubles as idempotency key, since execution is at-least-once. An optional `token` is sent as `x-trimtab-token` too, for n8n's built-in webhook authentication (Header Auth), which can't check a signature. A 2xx answer is the result (its `summary`, if any, is the one-line summary); anything else fails the action with n8n's answer. An answer that names a `pullRequest` (repo, number, https url, head, base, optionally draft) makes the case track it, as the GitHub connector does ([ADR 0013](0013-github-connector-and-pull-request-tracking.md)), so a pipeline's pull request is linked to the action that opened it. The effect has happened by then, so a malformed report doesn't fail the action; the result says why nothing was tracked. Undoing posts the original action and its result to the undo webhook. Webhooks must be on the configured instance; a webhook elsewhere stops the server.
- **The pipeline proposes over REST** with its agent token (`POST /api/actions`), instead of acting itself. Its credentials for the ticket system and GitHub stay in n8n; the effect happens in the workflow behind the webhook, only after Trimtab's decision.
- **Waiting without polling.** A proposal may name `callbackUrl`, the resume URL of an n8n Wait node. Once the action is refused, rejected, carried out or has failed, Trimtab posts its status, decision, reason, result or error there, signed like every call. The `CallbackService` reads the audit log past a cursor, like the breakers, so a restart misses nothing. Each action is reported once; a failed callback is logged, not retried, and the workflow can still ask for the action's status.
- **Only the tenant's own n8n is called back.** A callback URL must be on the tenant's n8n instance; without n8n, none is accepted, so a proposal can't make Trimtab call an internal address. The URL works like a key to the workflow run, so it is stored with the action but left out of every API answer.

## Consequences

- An existing n8n pipeline comes under governance by replacing its direct writes with a call to Trimtab and a Wait node. Its workflows stay where they are.
- Trimtab never holds the pipeline's credentials, but it can only be as careful as the workflows behind the webhooks: they must check the signature and honour the idempotency key.
- A callback that n8n misses is not resent. Workflows that can't afford that keep a timeout on their Wait node and ask for the action's status.
