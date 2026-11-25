# 0019. Policy changes are T3 actions with four eyes

Status: Accepted
Date: 2026-11-25

## Context

Since [ADR 0018](0018-policy-versions-in-the-database.md), the active policy lives in the database and can change while Trimtab runs. The concepts promise that changing the policy is a critical action like any other: proposed, rated, approved by a person, recorded, and carried out by Trimtab. The trust ramp (phase 4) and postmortems will propose changes, so a change must not depend on someone editing a file on the server.

Two risks come with it. One person could propose and approve a change that widens what agents may do. And a change could lower the bar for the next change, until changes need no approval at all.

## Decision

- **A change is the action `policy.change`.** Its target names the policy, and its payload holds the complete new YAML, the version it replaces and a summary. Admins propose it on the Policy page (`POST /api/policy/changes`) or with `trimtab policy propose --reason`. Trimtab's own agent proposes it for them, with the person recorded as requester (as with undo, [ADR 0017](0017-compensations-and-rollback.md)). The default policy grants that agent `policy.change` and rates the type T3.
- **Every change gets its own case** ("Policy change: …", source `policy`), unless it belongs to one already (an incident's case in work package 5). That keeps the invariant that every action hangs off a case. The case page shows the change's timeline, and the pipeline has no rules for such cases.
- **Trimtab's own connector carries it out.** The executor runs it like any action; the `PolicyConnector` activates the version. Changing Trimtab is not an external system, so the connector lives with the services, not in `packages/connectors`, and the outbox never simulates it. If another version was activated after the proposal, the change fails instead of silently replacing a version its approver never saw. A retried execution finds the version it activated already. Each version records the action that activated it, which shows who proposed and who approved it.
- **Four eyes on every T3 action.** Whoever proposed it, asked Trimtab to propose it, or amended it can't approve it. They may reject it, which withdraws it. The check runs in the decision's transaction, against the audit log. The console disables "Approve" for them and says why.
- **Actions Trimtab proposes for a person can't be amended.** They are rejected and asked for again, so the four-eyes check and the diff an approver sees stay simple.
- **The policy can't lower the bar for changing itself.** A source that would rate `policy.change` below T3, or let it run without a person, is refused at proposal and at activation, including by the CLI (`assertGuardsItsOwnChange` in `packages/policy`). A policy that refuses changes outright passes, since that raises the bar; the CLI can still activate a policy for recovery.
- **No undo.** Reverting means proposing the previous version again, which is shown as a diff and approved like any change.

## Consequences

- One person can't change the policy on their own through the console. The CLI's `policy activate` remains for setup and recovery by whoever has direct database access, and it is audited as `system:cli`.
- Approvers see exactly what changes: the action card shows the diff against the version the change replaces.
- While Trimtab is halted, nothing executes, policy changes included. A halt that needs a policy change is lifted, or the change is activated with the CLI.
- Any approver may approve a policy change proposed by someone else. Roles stay coarse for now: only proposing needs an admin.
