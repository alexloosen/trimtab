# 0002. Run TypeScript directly on Node, without a build step

Status: Accepted
Date: 2026-11-24

## Context

The server, CLI and packages are TypeScript. A build step (tsc, tsup, esbuild) adds configuration, output directories, source maps and a class of "stale build" bugs. Node 24 can strip type annotations and run `.ts` files directly.

## Decision

- Node runs the `.ts` sources as they are. `tsc` only type-checks (`noEmit`).
- Code uses erasable syntax only (`erasableSyntaxOnly`): no `enum`, no parameter properties, no `namespace`. Constants use `as const` arrays and derived union types instead of enums.
- Local imports carry the `.ts` extension; workspace packages export their `src/index.ts`.
- The console is the exception: Vite bundles it for the browser.

## Consequences

- No build output for the server; what runs is what is in the repository.
- Some TypeScript features are off limits. The lint and typecheck configuration enforces that.
- Node 24 or later is required. Published packages (if ever) would need a build step then.
