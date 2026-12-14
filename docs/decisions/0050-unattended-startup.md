# 0050. Separate Windows setup from unattended startup

Accepted, 2026-12-13. Extends [0033](0033-one-process-that-restarts-itself.md) and [0049](0049-shared-distribution.md).

## Context

A scheduled task can start outside the extracted package. The interactive launcher pauses on failure. [0058](0058-lan-pairing.md) moved the hostname prompt to the optional address configuration tool. When pointed at an empty Docker engine, Compose can create a new database for an existing installation. Regenerating a missing key also leaves existing encrypted settings unreadable.

## Decision

Resolve paths from the package location. Only an interactive first launch may provision a database and settings key. Keep the generated project and credential in the restricted `data/setup-pending.json` until Postgres is healthy and the key is available. Rename that file to `installation.json` before starting the supervisor. Existing completed installations already have the latter file.

On subsequent launches require the original Compose volume by its project name. Use `--no-recreate` to avoid disturbing a running database. Require the settings key in the launcher and every server process, including console restarts. Source installations can opt in with `TRIMTAB_REQUIRE_SETTINGS_KEY=on`.

Run `node start.ts --service` under the scheduler. Missing or incomplete installation state exits with an error. The supervisor still handles administrator restarts and passes crashes back to the scheduler.

## Consequences

First setup interrupted before provisioning finishes can be retried interactively. A missing volume or key needs operator recovery. A matching volume name alone cannot establish the integrity of restored data. Verify the database, settings key and independent audit anchors together. The [local rehearsal](../installation.md#windows-package-checks) exercises the launcher over loopback. The target host still needs an unattended reboot and separate-client checks.
