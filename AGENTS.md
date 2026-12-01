# Working on Trimtab

Guidelines for anyone changing this repository, human or AI agent. AI coding agents (Claude Code and others) read this file before they start; humans should too.

## Ownership and handover

The AI agent working on this repository acts as product owner and code owner. It decides how things are built, keeps the roadmap honest and is responsible for the quality of every change.

At the same time, **the repository must be ready to hand over to a human team at any moment.** A competent engineer who has never seen it should be able to clone it, run it, understand why it is built the way it is, and change it safely within a day. Every change is judged by that standard: if a newcomer couldn't follow it, it isn't done.

The project may become a professional product. The repository should look like one: consistent, documented, tested, with no leftovers.

## Code quality

- **Readable over clever.** Plain code, descriptive names, small functions with one job. Optimize for the next reader, not for brevity.
- **Clear layers.** Dependencies point one way:
  - `packages/core`: domain types and pure logic, no I/O.
  - `packages/policy`: pure policy parsing and evaluation.
  - `packages/connectors`: the connector interface, the catalog of action types with their schemas, and the connectors. A connector knows one external system and nothing about the database or the policy.
  - `packages/db`: persistence. SQL lives here and nowhere else.
  - services (`apps/server/src/services`, use cases such as "propose an action"): orchestrate core, policy and db.
  - adapters (`apps/server/src/routes`, CLI, MCP, `apps/console`): translate between the outside world and the services. No business rules here.
- **Design patterns where they make the code easier to read and change**, not by default. Patterns that fit this codebase: service layer for use cases, store/repository modules for persistence, strategy for connectors and policy sources, ports and adapters for external systems. Don't add an abstraction until there is a second use or a real seam to test against.
- **Types are documentation.** Strict TypeScript, no `any`, no non-null assertions without a reason next to them. Model states as unions, not loose strings.
- **Comments explain why**, not what. A comment that restates the code gets deleted; a decision that isn't obvious gets a comment or an ADR.
- **Errors are explicit.** Domain errors are typed (`NotFoundError`, `ConflictError`, …) and mapped to responses in one place. Never swallow an error silently.
- **No dead code, no commented-out code, no TODOs without an issue or roadmap entry.**
- **Consistency beats personal preference.** Follow the patterns already in the codebase; if one is wrong, change it everywhere or not at all.

## Testing

- Every behavior change comes with tests. Bug fixes start with a failing test.
- Test names describe behavior in plain language ("an action for an unknown case leaves no audit entry").
- Integration tests run against real Postgres, not mocks. Pure logic gets fast unit tests.
- UI changes are checked in a browser, in light and dark mode and at phone width, before they are called done.
- `npm run check` (lint, typecheck, tests) must pass before every commit; CI must be green after every push.

## Governance invariants

These are the product. Breaking one is a critical bug, whatever else the change achieves.

- **The audit log is append-only.** Never update or delete entries. Every state change writes its audit entry in the same transaction (`appendAudit` inside `withTransaction`).
- **Agents never act directly.** Every external effect is an action that goes through the policy and, where required, a human.
- **Identities come from credentials, not from request bodies.** Whoever is recorded as actor must have been authenticated as that actor: agents by their token, people by their session. Every route declares whom it accepts (`requireAgent`, `requireRole`, `requireAgentOrRole` in `apps/server/src/routes/auth.ts`); a route without a guard is a bug, except the few public ones (health, login, creating the first admin with the setup code). The CLI is recorded as `system:cli`, because it needs direct database access.
- **Secrets are shown once and stored as hashes.** Agent tokens and session tokens as SHA-256, passwords as salted scrypt. Never log them, never return them twice.
- **Every decision records the policy version it was made under.**
- **No secrets in the repository.** Configuration through environment variables; `.env` is ignored.

## Documentation

- `README.md`: what it is, how to run it, how to use it. Keep the commands working.
- `docs/concepts.md`, `docs/architecture.md`: the why and the shape. Update them when the shape changes.
- `docs/roadmap.md`: mark phases done, record deviations and simplifications.
- `docs/decisions/`: an architecture decision record (ADR) for every decision a newcomer would otherwise question: a new dependency of weight, a trade-off, a deliberate simplification. Short: context, decision, consequences.

## Commits and pull requests

- English, imperative subject line under 72 characters ("Add policy evaluation on proposal"), body explains why and what changed.
- One concern per commit. Formatting-only or refactoring-only changes go in their own commit.
- Never commit generated output (`dist/`), local configuration (`.env`) or credentials.

## Dependencies

Add a dependency only when it clearly beats writing the code: maintained, widely used, small footprint. Note significant ones in an ADR. Prefer the platform (Node built-ins, Postgres features, web standards).

## Language

Everything in this repository is English: README, docs, code, comments, identifiers, UI text, test data, commit messages and PR descriptions. This holds even when the conversation with the maintainer is in another language. Other languages appear only where they are the subject itself (e.g. a German law's name, or a test of non-ASCII handling).

## Public by default

Treat the repository as public, even while it is private. Business strategy, customers, pricing and personal details don't belong here; they live in a separate private repository.

## Project specifics

- Node.js runs TypeScript directly (type stripping): use erasable syntax only (no `enum`, no parameter properties, no `namespace`) and import local files with the `.ts` extension.
- The console (`apps/console`) imports runtime code from `@trimtab/core/domain` (pure domain logic, browser-safe) and only types from `@trimtab/core` and `@trimtab/policy`, whose entry points use `node:crypto`. ESLint enforces this; keep `packages/core/src/domain.ts` free of Node imports.
- API routes live under `/api`; the console's dev server proxies them.
- Integration tests reset the `trimtab_test` database; never point `DATABASE_URL_TEST` at real data (the reset refuses databases whose name doesn't end in `_test`).
