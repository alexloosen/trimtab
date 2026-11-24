# Trimtab – working rules

## Language

Everything in this repository is English: README, docs, code, comments, identifiers, test data, commit messages and PR descriptions. This holds even when the conversation with the maintainer is in German. German appears only where it is the subject itself (e.g. a German law's name, or a test of non-ASCII handling).

## Project

- Docs: [concepts](docs/concepts.md), [architecture](docs/architecture.md), [roadmap](docs/roadmap.md). Mark a phase done in the roadmap and record deviations there.
- This repository may become public. Business strategy, customers, pricing and personal details don't belong here; they live in a separate private repository.
- Node.js runs TypeScript directly (type stripping): use erasable syntax only (no `enum`, no parameter properties, no `namespace`) and import local files with the `.ts` extension.
- `npm run check` runs lint, typecheck and tests; the tests need Postgres (`npm run db:up`).
- The console (`apps/console`) may import only types from `@trimtab/core` and `@trimtab/policy` (`import type`): their runtime code uses `node:crypto` and must not end up in the browser bundle. UI text is English too.
- API routes live under `/api`; the console's dev server proxies them.
- The audit log is append-only. Never update or delete entries; every state change writes its audit entry in the same transaction (`appendAudit` inside `withTransaction`).
