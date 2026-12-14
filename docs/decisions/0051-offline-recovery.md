# 0051. Rehearse offline recovery against independent evidence

Accepted, 2026-12-13. Extends [0008](0008-audit-anchoring.md), [0031](0031-configuration-in-the-console.md) and [0050](0050-unattended-startup.md).

## Context

A successful database restore can leave encrypted settings unreadable or lose a recent decision. A valid hash chain can end before the latest independent anchor. Starting the ordinary server to investigate would also enable workers and might execute approved actions.

## Decision

Run recovery from the CLI under the existing installation ownership lock. Require a pre-existing settings key, a complete audit chain and an independent anchor covering every tenant's head. Refuse missing or unknown migrations in the source history. Check the original database before and after the dump. Export a Postgres snapshot for the local container's `pg_dump` to import and stream the custom archive as bytes.

Use the settings key with a distinct AES-GCM binding to authenticate a versioned manifest. It contains the archive SHA-256, schema histories, tenant audit heads, counts and fingerprints of the anchor history, settings, case identities, decisions and policy versions. Store the manifest alongside the sensitive dump. Keep the actual key and independent anchor files elsewhere. The manifest cannot replace them.

Authenticate both files before invoking `pg_restore`. Only restore automatically into a fresh loopback-only Postgres container created by this command. Compare the restored evidence before and after applying migrations. Remove that container on exit. Keep real cutover under operator control and offer the same checks read-only against an already migrated installation. Recovery never starts a server, schedules a job or writes an anchor.

## Consequences

Capture requires downtime and a local Docker database. Administrators must still protect the dump at rest, retain the previous build and matching secrets, account for any newer independent evidence and reconcile interrupted external work. A restored installation with an unexplained difference stays offline. A future migration that intentionally changes the compared data needs an explicit compatibility check.

With no release tag to upgrade from, the [automated test](../../apps/server/test/recovery.integration.ts) extracts a pinned earlier commit and uses its own migrations, policy and services to populate the source. It shares the locked third-party dependencies. Update this baseline when a release exists and review dependency compatibility. The [operator exercise](../pilot-runbook.md#recovery-rehearsal) remains separate.
