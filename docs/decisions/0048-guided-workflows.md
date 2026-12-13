# 0048. Bind a guided workflow to one reporter and one test write

Accepted, 2026-12-13

## Context

An operator needs to follow an existing n8n workflow before deciding to put a specific write under policy. Asking for raw JSON, secret-bearing exports or an n8n plugin would make handover harder. A client-side amount comparison could be bypassed.

## Decision

Use standard n8n nodes. Generate inactive exports in the console from a mapping. The sample stays local. A shared browser-safe parser selects a short reference, title, optional public link and safe scalar fields. The server independently checks them. Use the connection ID as a case namespace. Bind the input snapshot to the attempt in the same transaction as the first report. Receipts of real events measure coverage. A delivery check creates no business case.

An administrator can add a single write to an idle Observe connection. Keep its original case keys. Require a verified reporter and a challenge round trip to a fixed webhook on the configured n8n origin. Disable redirects. The reporter supplies neither an executor URL nor a new amount at proposal time. Reserve `workflow.write` and the `workflow.` claim prefix for the guided path. Explicitly protect the action from Shadow Mode and amendment. A threshold can tighten an allow to a queue. Policy denials, holds and human review remain in force. Lock the approval deadline in the database, expire queued actions from the server loop and check the deadline again at execution and receipt time.

Use [a test ledger](../../packages/db/migrations/043_workflows.sql) as the destination. Its primary key is the action ID. The authenticated executor can record a receipt only for its own executing action. Serialize receipt and settlement on that action. Even a lost webhook response or executor restart can be resolved by reading the receipt. No arbitrary response text, workflow summary or approval proves the write. A completed receipt permits a new revision. A repeated revision skips across execution IDs.

## Consequences

Use one item per execution and one dedicated reporter for the supplied test endpoint. The illustrative write records an audit-backed ledger entry. A real destination needs its own governed connector with idempotency and reconciliation evidence. The guided template does not authorize or implement payments. A connection can be disconnected only after its work drains. Reconnecting preserves history and requires authentication again. A revoked credential or an unreachable upstream must be diagnosed from the server that attempted delivery.
