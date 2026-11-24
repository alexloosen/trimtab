# Trimtab

Orchestration and governance for AI agents: agents act only through a gateway that checks every action against policies and risk tiers, queues what needs a human, and records everything in a tamper-evident audit log.

- [Concepts](docs/concepts.md): principles, risk tiers, the reference pipeline
- [Architecture](docs/architecture.md): building blocks, tech stack, layout
- [Roadmap](docs/roadmap.md): phases and current status

Status: **phase 0**: domain model, Postgres and a hash-chained audit log, plus an API through which agents propose actions. Nothing is executed yet, and there is no policy engine yet.

## Requirements

- Node.js 24 or later. TypeScript runs directly on Node, with no build step.
- Docker (for Postgres).

## Getting started

```powershell
npm install
npm run db:up        # Postgres on 127.0.0.1:5432 (databases trimtab and trimtab_test)
npm run db:migrate
npm run dev          # API on http://127.0.0.1:4100
```

| Command | Purpose |
|---|---|
| `npm run check` | Lint, typecheck and all tests (the tests need Postgres running) |
| `npm run trimtab -- audit verify` | Verifies the audit log's hash chain, exit code 1 if broken |
| `npm run trimtab -- db migrate` | Applies pending migrations |

Configuration via environment variables, see [.env.example](.env.example).

## API (phase 0)

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/cases` | Open a case (`title`, optional `source`) |
| `GET` | `/cases/:id` · `/cases/:id/actions` | A case and its actions |
| `POST` | `/actions` | Propose an action (`caseId`, `agentId`, `type`, `target`, `payload`, `reason`, optional `compensation`) |
| `GET` | `/actions/:id` | Read an action |
| `GET` | `/audit?afterSeq=&limit=&caseId=` | Read the audit log page by page |
| `GET` | `/audit/verify` | Verify the hash chain |

The API has no authentication yet and therefore only listens on `127.0.0.1`.

## Layout

```
apps/server         API (Fastify), CLI
packages/core       Domain model, canonical JSON, hash chain, status transitions (no I/O)
packages/db         Postgres: migrations, audit store, cases and actions
db/init             Init scripts for the Postgres container
```

## Audit log

Each entry contains the SHA-256 hash of its content and the hash of the previous entry. The content is serialized as canonical JSON before hashing. An entry is always written in the same transaction as the change it records. An advisory lock makes concurrent writers form one gapless chain. A database trigger blocks `UPDATE`, `DELETE` and `TRUNCATE`.

What the chain detects: changed, removed and reordered entries. What it can't detect on its own: truncation of the newest entries. That needs the latest hash anchored outside the database at regular intervals (see the [roadmap](docs/roadmap.md), phase 1).
