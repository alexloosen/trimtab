# 0001. Hash-chained, append-only audit log in Postgres

Status: Accepted
Date: 2026-11-24

## Context

Trimtab's value is proving who did what, under which rule. Auditors, insurers and works councils must be able to trust the log, including against someone with database access quietly editing history. A separate ledger product or blockchain would add operational weight that on-premises customers won't carry.

## Decision

- Audit entries live in one Postgres table, `audit_entries`.
- Each entry stores the SHA-256 hash of its canonical-JSON content and the hash of its predecessor. Entries are numbered without gaps.
- Writers serialize on a transaction-scoped advisory lock, so concurrent writers still form one chain.
- An entry is written in the same transaction as the change it records: either both exist or neither.
- A trigger rejects `UPDATE`, `DELETE` and `TRUNCATE` to prevent accidents. It is not the security boundary; the chain is.
- `trimtab audit verify` and `GET /api/audit/verify` recompute the chain.

## Consequences

- Changed, removed and reordered entries are detectable by anyone who can read the table.
- Truncating the newest entries is not detectable from the chain alone. The latest hash must be anchored outside the database (see ADR 0008).
- All writes to the log are serialized. That is fine at the expected volume (thousands of actions a day, not per second); revisit if it becomes a bottleneck.
- The right to erasure (GDPR) conflicts with an immutable log. Payloads with personal data will need pseudonymization before they are logged.
