# 0041 · Verification, connector recovery and server ownership

Accepted, 2026-12-12

[ADR 0054](0054-effect-recovery.md) extends receipt checks and supersedes the original follow-up queue below.

## Context

A browser poll used to recompute the entire audit chain. A restarted executor could retry a remote effect after a crash between acceptance and recording. A second server could interrupt healthy jobs during startup.

## Decision

One Postgres session holds an installation advisory lock before migrations and worker recovery. Losing it terminates the worker process. Use a single instance and a direct database connection. Session locks cannot survive transaction pooling. Offline key rotation takes the same lock.

Each tenant shares one audit cursor. Every 30 seconds the verifier checks the previous head, new entries and external anchors. A full pass runs hourly and on manual request. The cursor stays in memory. Polls see the last successful coverage and time, and an unavailable or stale result overrides the green indicator. A historical edit behind the cursor may remain undetected until the full scan.

At claim time the executor records whether the effect is simulated. The action UUID remains the stable effect identifier across attempts. After interruption only an idempotent outbox simulation may run again. A real connector can reconcile read-only. Mail checks its outgoing Message-ID. Missing proof leaves a failed action for manual reconciliation. This supersedes the general retry assumption in ADR 0006.

## Consequences

The database lock cannot stop an already accepted remote operation. Failover requires inspecting the provider and any orphaned containers. Never repeat a real action solely because its local completion record is missing.

The retry queue stores failed artifact indexing and queued approval email by action revision and recipient. It stores no message contents. Retries back off and stop after five failures. The sender checks that the same revision is still queued and the recipient remains eligible. A replacement email invalidates the previous code. Notification delivery can still duplicate after an uncertain SMTP response. A process exit before enqueueing the failure can still lose a follow-up. Chat and PR notices do not yet have durable retries.
