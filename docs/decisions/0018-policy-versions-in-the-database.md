# 0018. Policy versions in the database

Status: Accepted
Date: 2026-11-25

## Context

[ADR 0003](0003-policy-as-yaml.md) made the policy a YAML file read at startup: changing it meant editing the file and restarting the server, and the policy that applied was whatever file the server happened to be started with. Phase 4 makes policy changes actions that a second person approves and that take effect without a restart, and the trust ramp proposes such changes on its own. That needs one place that says which policy applies, a history of who changed it and why, and a guarantee that a decision isn't made under a version that has just been replaced.

Writing approved changes back into the file was considered and rejected: several server processes would race on one file, a change would only apply after a commit and a deploy, and the file's history in git wouldn't say who approved what.

## Decision

- **The format stays YAML.** The active version and its history live in the table `policy_versions` (migration 018), one row per activation with the source, the version (`<id>@<hash>`, as before), the reason, who activated it and when. Rows are never changed or removed; a trigger refuses it. The newest row is the active policy, and going back means activating an earlier source again.
- **Every activation is audited** as `policy.activated` in the same transaction, with the version it replaces and the source's SHA-256. The source itself stays in the table, as notes and resolutions do with incidents.
- **The file seeds the first version.** On the first start against an empty database, the server (recorded as `system:server`) activates `TRIMTAB_POLICY_FILE`. After that, the database decides: a file that differs from the active policy is reported in the log and by `trimtab policy status`, and not applied. `trimtab policy activate --reason <text>` activates the file as the CLI (`system:cli`, which has direct database access anyway), for setup and recovery; `trimtab policy export` writes the active policy back to a file, so it can still be reviewed and kept like code. In normal operation, the policy changes through the approved `policy.change` action ([ADR 0019](0019-policy-changes-as-actions.md)).
- **Services read the policy when they need it,** through a `PolicySource` instead of an instance built in at startup. `StoredPolicy` reads the active version's number with one indexed query and parses each version once. There is no notification between processes: every process sees a new version at its next read.
- **A decision is made under the version that is active when it is recorded.** A proposal reads the policy inside its transaction under a shared advisory lock; activation takes the same lock exclusively. A new version waits for the proposals being rated, and those that come after are rated under it.
- **Activation names the version it replaces.** If another version was activated in the meantime, activation fails with a conflict instead of overwriting a change its author hasn't seen.

## Consequences

- The policy can change while Trimtab runs, and the console's Policy page shows every version with what it changed.
- Editing `policies/default.yaml` no longer changes a running installation on restart; developers activate it with the CLI. The server's log says so when the file and the database differ.
- Tests that rate actions under a policy of their own pass it as a fixed `PolicySource`; the database path has tests of its own.
- Rating an action costs one more small query, and the rare activation waits for proposals in flight.
- [ADR 0003](0003-policy-as-yaml.md) still holds for the format and the evaluator; its note on restarting is superseded by this ADR.
