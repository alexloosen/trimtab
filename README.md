# Trimtab

Orchestration and governance for AI agents: agents act only through a gateway that checks every action against policies and risk tiers, queues what needs a human, and records everything in a tamper-evident audit log.

- [Concepts](docs/concepts.md): principles, risk tiers, the reference pipeline
- [Architecture](docs/architecture.md): building blocks, tech stack, layout
- [Roadmap](docs/roadmap.md): phases and current status
- [Decisions](docs/decisions/README.md): architecture decision records
- [Contributing](AGENTS.md): code quality, testing and governance rules for humans and AI agents

Status: **phase 1b in progress**. Registered agents propose actions through the API with their own tokens, a YAML policy rates each one and decides whether it runs on its own, waits for a human or is rejected, and a web console lets a human work through the queue. Everything lands in a hash-chained audit log. Approved actions are not executed yet, and humans don't log in yet.

## Requirements

- Node.js 24 or later. TypeScript runs directly on Node, with no build step.
- Docker (for Postgres).

## Getting started

```powershell
npm install
copy .env.example .env   # then set TRIMTAB_OPERATOR to your name, e.g. TRIMTAB_OPERATOR=jane
npm run db:up            # Postgres on 127.0.0.1:5432 (databases trimtab and trimtab_test)
npm run db:migrate
npm run demo:seed        # demo agents and three cases from the reference pipeline
npm run dev              # API on :4100, console on http://127.0.0.1:5173
```

`TRIMTAB_OPERATOR` names the human recorded for approvals and rejections. Without it, the console shows the queue but refuses decisions, because the audit log needs to know who decided.

On Windows, if PowerShell refuses to run `npm` ("running scripts is disabled"), use `npm.cmd` or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

| Command | Purpose |
|---|---|
| `npm run dev` | API server and console with hot reload |
| `npm run build` then `npm start` | Build the console; the API server then serves it at http://127.0.0.1:4100 |
| `npm run check` | Lint, typecheck and all tests (the tests need Postgres running) |
| `npm run demo:seed` | Add the demo cases again (new ones on every run; agents only once) |
| `npm run trimtab -- agent add <id> --description "…"` | Register an agent and print its token, once |
| `npm run trimtab -- agent list` · `pause <id>` · `resume <id>` · `rotate <id>` | Manage agents; `rotate` issues a new token and invalidates the old one |
| `npm run trimtab -- audit verify` | Verify the audit log's hash chain, exit code 1 if broken |
| `npm run trimtab -- policy check` | Validate the policy file and print its version |
| `npm run trimtab -- db migrate` | Apply pending migrations |

Configuration via environment variables or `.env`, see [.env.example](.env.example).

## Policy

[`policies/default.yaml`](policies/default.yaml) maps action types to risk tiers and each tier to a decision:

```yaml
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
rules:
  - match: mail.send          # * matches one dotted segment, ** any number
    tier: T2
    reason: Reaches the customer and cannot be taken back.
```

Rules are checked top to bottom and the first match wins; a rule can override its tier's decision (e.g. `decision: deny`). Anything no rule covers falls back to `fallback`. The policy's version is its id plus a hash of the file, and it is recorded with every decision. Restart the server after changing the file.

## Agents

Every agent is registered and proposes actions with its own bearer token. The audit log records the agent the token belongs to; a request body cannot claim another identity.

```powershell
npm run trimtab -- agent add clarifier --description "Asks customers follow-up questions"
```

The token is printed once and only its hash is stored. Send it with every proposal:

```powershell
$headers = @{ Authorization = "Bearer tt_…" }
$body = '{"caseId":"…","type":"mail.send","target":{"to":"customer@example.com"},"payload":{"subject":"…","body":"…"},"reason":"…"}'
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4100/api/actions -Headers $headers -ContentType application/json -Body $body
```

A paused agent's token is refused (`403`) until it is resumed; an unknown or rotated token gets `401`.

## API

All routes are under `/api`. Proposing actions needs an agent token; humans don't log in yet, so the server only listens on `127.0.0.1`.

| Method | Path | Purpose |
|---|---|---|
| `POST` | `/cases` | Open a case (`title`, optional `source`) |
| `GET` | `/cases` | Cases with action counts |
| `GET` | `/cases/:id` · `/cases/:id/actions` | A case and its actions |
| `POST` | `/actions` | Propose an action as the agent of the bearer token (`caseId`, `type`, `target`, `payload`, `reason`, optional `compensation`); the policy decides at once |
| `GET` | `/actions?status=&caseId=` | List actions, oldest first |
| `GET` | `/actions/:id` | Read an action |
| `POST` | `/actions/:id/approve` · `/actions/:id/reject` | Decide a queued action (optional `comment`) |
| `GET` | `/audit?afterSeq=&limit=&caseId=` | Read the audit log page by page |
| `GET` | `/audit/verify` | Verify the hash chain |
| `GET` | `/agents` · `/agents/:id` | Registered agents and their status (never their tokens) |
| `GET` | `/policy` · `/me` | The active policy; the configured operator |

## Layout

```
apps/server         API (Fastify), CLI, demo seed
apps/console        Web console (React + Vite)
packages/core       Domain model, canonical JSON, hash chain, status transitions (no I/O)
packages/db         Postgres: migrations, audit store, cases and actions
packages/policy     Policy parser and evaluator
policies/           Policy files
db/init             Init scripts for the Postgres container
```

## Audit log

Each entry contains the SHA-256 hash of its content and the hash of the previous entry. The content is serialized as canonical JSON before hashing. An entry is always written in the same transaction as the change it records. An advisory lock makes concurrent writers form one gapless chain. A database trigger blocks `UPDATE`, `DELETE` and `TRUNCATE`.

What the chain detects: changed, removed and reordered entries. What it can't detect on its own: truncation of the newest entries. That needs the latest hash anchored outside the database at regular intervals (see the [roadmap](docs/roadmap.md), phase 1b).
