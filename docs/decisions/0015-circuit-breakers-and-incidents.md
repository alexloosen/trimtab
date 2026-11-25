# 0015. Circuit breakers open incidents

Status: Accepted (implemented in phase 3, work packages 2 and 3)
Date: 2026-11-24

## Context

A person makes a mistake once; an agent with a wrong pattern makes it a thousand times, in parallel, within minutes (concepts, principle 3). Budgets (ADR 0007) cap volume, but they queue or refuse single actions: they don't notice that something is wrong, and they don't stop the agent. Somebody has to find out, and the evidence has to be kept.

## Decision

- **Breaker rules live in the policy file** (`breakers:`), next to budgets, because they are part of what an organization accepts from its agents. A rule has a condition, a window and a consequence. The first conditions are:
  - `repeat`: the same action (type, target and payload hash) proposed N times within the window, e.g. a mail draft in a loop.
  - `rejections`: N of an agent's last M actions rejected by people or the policy.
  - `failures`: N executions failed in a row.
  - `cost`: an agent's model cost within the window above an amount.
- **Breakers watch the audit log**, like the pipeline engine (ADR 0012): a cursor, no events of their own, and a restart misses nothing. Their checks run in the proposal's transaction for `repeat`, so the action that trips the breaker is itself held back (queued, not executed).
- **Tripping uses the kill switches** (ADR 0014): the rule names the scope it pauses, the agent by default, or the pipeline, or everything. The pause is recorded with the breaker as actor and the rule as reason.
- **Every trip opens an incident**: a record with the rule, the agent, the cases, the actions that matched, the switch it flipped, and a status (`open`, `contained`, `resolved`). Approvers see open incidents in the console's navigation, resolve them with a note, and resume what was paused from the incident. People can open incidents by hand too. The full incident flow, with postmortem and proposed policy change, is phase 4: since then, a resolved incident becomes `reviewed` once its postmortem is written, and policy changes proposed from it are linked to it ([ADR 0019](0019-policy-changes-as-actions.md)).

**As built (breakers).** Conditions take `count`, `of`, `minutes` and `usd` as plain numbers, and `match` (default `**`). One problem makes one incident: a breaker doesn't trip for a scope that is stopped already, whoever stopped it. The breakers' cursor starts at the end of the audit log, so adding a breaker doesn't judge the past. The per-agent lock in the proposal transaction also prepares hard budgets (ADR 0016).

## Consequences

- The policy now says not only what agents may do but also what Trimtab treats as abnormal; the policy version recorded with each trip shows which rule did it.
- Breakers can pause too eagerly. That costs a delay and a click, which is the right trade for an operations product; the rules are tuned in the policy file.
- Phase 3's done criterion (a mail-drafting loop is stopped and an incident is opened) is exactly a `repeat` breaker on `mail.draft`.
