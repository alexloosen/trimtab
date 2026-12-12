# 0038 · Policy review and replay

Accepted, 2026-12-12

## Context

A target is enough to test a grant. A decision also depends on proposal-time evidence, the agent's recent usage and what the payload contains. A historical action alone cannot reconstruct those facts.

## Decision

The read-only permission endpoint validates the target with the catalog and calls the policy evaluator. It never accepts a caller identity, creates an action or invokes an integration. The answer distinguishes eligibility, simulated effects, current holds and unavailable facts.

Each new action records its usage snapshot and available verification booleans in the proposal transaction. Keep at most 100 repository paths of at most 500 characters each. Omit the entire list when a scanner flags it or the limits are exceeded. Never add a second copy of the proposed payload. Replay applies the current catalog's reversibility and the same payload scanners. It excludes legacy, amended, redacted, unrecognized and materially incomplete examples from the comparison. It does not reconstruct operational holds, repeat breakers or Shadow Mode.

The editor holds a draft only in component memory. Changes, incident follow-ups and restores carry the compared version. A conflict requires another comparison. Existing clients can omit the policy base on proposals and restores. Direct activation still requires the expected version.

## Consequences

Migration 032 adds a nullable JSON column. There is no backfill or audit rewrite. Counts describe only comparable examples. A changed environment or future activity can still change a live decision.

Browser tests use playwright-core as a development dependency, the installed Chrome browser and the built console. Intercepted synthetic API responses isolate UI behavior from Postgres integration tests and avoid external effects.
