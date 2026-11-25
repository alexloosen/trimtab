# 0020. Track record and trust ramp

Status: Accepted
Date: 2026-11-25

## Context

The concepts promise that people stay above the process without turning into a rubber stamp: when they approve the same kind of action again and again without changing it, Trimtab proposes letting it through. That needs a record of how decisions went, a rule for when trust is earned and lost, and a way to change the policy that a person still decides. Since [ADR 0019](0019-policy-changes-as-actions.md), policy changes are T3 actions with four eyes, so the ramp only has to propose one.

## Decision

- **The track record is computed, not stored.** For an agent and an action type, it is built from the agent's actions a person decided, with what happened to each since: approved unchanged, amended, rejected, failed, undone ([ADR 0017](0017-compensations-and-rollback.md)), or named by an incident ([ADR 0015](0015-circuit-breakers-and-incidents.md)). The **streak** counts clean approvals in a row, newest first, and ends at the first amendment, rejection, failure, undo or incident. Actions the policy decided on its own don't count; nobody looked at them. `GET /api/agents/:id/track-record` and the agent's page in the console show it per type.
- **The policy says what can earn trust.** A `trustRamp` section lists type patterns, how many clean approvals in a row it takes (`after`, at least 2) and why. The default policy lets customer mail earn it after ten. Only an action a rule sends to a person can earn trust: not one held by a budget, a halt or a breaker, and never a T3 action.
- **Trimtab proposes, a person decides.** After each decision by a person, the ramp checks that agent and type. Once the streak reaches `after`, and no proposal for them is open, it proposes a `policy.change` as `system:trust-ramp`. The change adds a rule for that agent and type with `decision: allow`, at the tier the type has now ([work package 3's scoped rules](../roadmap.md)). The rule's reason names the track record, and the payload lists the approvals it rests on. The ramp inserts the rule as text above the rule it overrides, so the rest of the file stays byte for byte the same and the approver's diff shows only the new rule. The change is T3, so a person approves it; since nobody asked for it, any approver may.
- **A refused proposal starts the count again.** After a rejected (or failed) proposal for an agent and type, only approvals decided afterwards count, so the same proposal doesn't come back with the next approval.
- **Checks run in turn, inside the decision.** The decision awaits the check, which never fails it: errors are logged. Checks run one at a time per process, so two approvals at the same moment don't propose twice.

## Consequences

- Trust is earned per agent and type, never for everyone, and always by a person's decision recorded in the audit log under the policy version it creates.
- Once trusted, the agent's actions of that type no longer reach a person, so they add nothing to the track record. What still guards them are budgets, circuit breakers and undo. Taking trust back is a policy change, e.g. proposed in a postmortem (work package 5); the ramp doesn't withdraw it on its own.
- The rule is scoped to the agent, not to targets. "Follow-up questions to existing customers" would need the ramp to also learn target patterns; that is left out until a real case needs it.
- Two server processes could each propose the same change at the same moment. The second is harmless: once one is approved, the other fails if approved too, because the policy has moved on, and can be rejected.
