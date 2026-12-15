# 0062. Share a ticket across workers and bind retries to the original proposal

Accepted, 2026-12-15

## Context

The [guided connection](0048-guided-workflows.md) deliberately scopes a business reference to its field mapping. Independent schedulers and a direct client can instead share a stable ticket reference. A copied n8n child has a different execution ID from its parent. A lost grant response must never grant the work again, while a lost action response should let the worker recover the decision safely.

## Decision

Use the existing agent registration, project boundary, case, [claim](0045-external-step-claims.md), report and action paths. The generated children accept typed parent inputs, bind HTTP calls to a configured origin and supply an expected tenant and worker. This extra assertion can only refuse a mismatched credential. Keep the original reporter on each run and the parent execution in history. An optional run UUID on a report requires an existing matching attempt.

Make a proposal key optional for external REST clients. Serialize keyed attempts on the run row. Look up the key digest and canonical request digest in the original `action.proposed` audit entry through the indexed action and subject. A match returns a minimal receipt, even after an amendment or completion. A changed request conflicts. A new key still requires an active attempt and the normal proposal transaction. Keep unkeyed behavior for existing clients.

## Consequences

The audit is append-only. A keyed retry produces no second evaluation, budget charge, notification or delivery. Run ownership and project access still apply. The immutable request digest includes the original target, payload, type, reason, compensation and callback. No new migration or external idempotency service is needed. The key is scoped to an attempt. Provider deduplication and recovery still require the connector's action ID and destination evidence.

The generated children have no independent scheduler, provider credential or automatic stop capability. A successful credential check says nothing about which parent uses the helper, whether an original write path remains, or whether the worker can honor a stop.
