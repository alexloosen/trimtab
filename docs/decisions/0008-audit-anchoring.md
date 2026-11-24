# 0008. Anchor the audit log outside its database

Status: Accepted (implemented in phase 1b, work package 7)
Date: 2026-11-24

## Context

The hash chain (ADR 0001) detects changed, removed and reordered entries. It cannot detect two things someone with write access to the database could do:

- **cut off the newest entries**: a shorter chain is still a valid chain;
- **rewrite history and re-hash everything after it**: the rewritten chain is internally consistent.

Both need a fact that lives outside the database and that the same person cannot change as easily.

## Decision

- An **anchor** is a copy of one entry's number and hash, with the time it was taken: `{seq, hash, anchoredAt}`.
- Anchors go to an **anchor sink**, a strategy interface. The first implementation appends one JSON line per anchor to a file (`TRIMTAB_ANCHOR_FILE`, default `data/audit-anchors.jsonl`), which should live on a different disk or share than the database. Object storage, email or a public timestamping service can follow behind the same interface.
- The server anchors the newest entry at startup, every `TRIMTAB_ANCHOR_MINUTES` (default 15) and on shutdown. Admins can anchor on demand (console, `POST /api/audit/anchor`, `trimtab audit anchor`). Nothing is anchored when nothing is new.
- Before anchoring, the entries since the last anchor are verified. A broken chain is never anchored, because that would make it look legitimate.
- **Verification** (`GET /api/audit/verify`, `trimtab audit verify`, the console) checks the chain, then every anchor: the anchored entry must exist and have the anchored hash. A missing entry means the log was cut off; a different hash means it was rewritten.
- Anchoring is not itself recorded in the audit log: an entry per anchor would always create a newer, unanchored entry.

## Consequences

- Truncation and full rewrites up to the latest anchor are detectable by anyone who can read the anchor file.
- Entries written after the latest anchor are only protected by the chain until the next anchor; the interval is the window. A clean shutdown closes it.
- The protection is only as good as the separation of the anchor file from the database. On a single machine with one administrator it raises the effort, but doesn't prevent tampering; for real deployments the sink should be write-once or held by another party.
- A damaged anchor file makes verification fail loudly instead of skipping lines, since it is itself evidence of tampering.
