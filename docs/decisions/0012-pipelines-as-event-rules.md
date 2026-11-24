# 0012. Pipelines as event rules that start agent runs

Status: Accepted (implemented in phase 2, work package 7)
Date: 2026-11-24

## Context

The reference pipeline is a sequence of agent roles, but real cases don't follow a straight line: customers answer late or twice, approvers reject, reviews send work back. A rigid workflow engine (BPMN, step functions) would model every branch up front and still fail on the unexpected.

## Decision

- A pipeline is a YAML file in `pipelines/`, reviewed like policies. It is a list of **rules**: when an event happens on a case (and optional conditions hold), start a run of a given agent role with a given instruction.
- Events come from what Trimtab already records: `message.received`, `action.executed` (by type), `action.rejected`, `pr.merged`, `pr.review_commented`, `case.opened`.
- The pipeline doesn't hold state of its own: a case's stage is derived from its events and actions, which are in the database and the audit log already. A restart loses nothing.
- Agents decide within their step (e.g. whether a spec is clear enough); the pipeline only decides who acts next. Loops are bounded by budgets (ADR 0007) and a per-case limit on agent runs.
- A case's pipeline can be paused and resumed by an approver; paused cases start no runs.

**As built.**
- Events are read from the audit log itself, past a cursor per pipeline (`pipeline_cursors`), in batches and in one transaction with the triggers they cause. Nothing has to emit events separately, nothing is missed across a restart, and two servers never read the same entries. A new pipeline starts at the end of the log; history is not replayed.
- The events and their attributes are a fixed catalog in `packages/pipeline` (pure, like the policy package): `case.opened`, `message.received` (`first`), `action.executed` / `action.rejected` / `action.failed` (`type`, `agent`; a policy refusal counts as rejected), `run.finished` (`agent`, `status`), `pr.opened`, `pr.commented` (`author`, and `fromTrimtab` and `agent` for an agent's comment, once the watcher has seen it), `pr.reviewed` (`author`, `verdict`), `pr.merged`, `pr.closed` (all with `repo`). For this, `message.received` now records whether the mail opened the case, and reviews record their verdict. A rule's `when` tests attributes for one value or any of a list; the parser refuses unknown events, attributes and value types.
- A fired rule becomes a trigger (`pipeline_triggers`): `pending` until it starts a run, `started` with the run, or `skipped` with the reason. A case runs one agent at a time, so triggers wait for the case's current run, in order. The same rule doesn't wait twice for a case: a second customer reply while the clarifier is busy doesn't queue a second clarifier run, since the next run reads the whole conversation anyway. This is the pipeline's only state, and it lives in the database.
- `maxRunsPerCase` (default 12) ends loops: further triggers are skipped, and a person takes over. Budgets (ADR 0007) still apply to every action.
- Pausing a case skips its waiting triggers and every new one until it is resumed; resuming doesn't replay what happened in between. Runs in progress continue. Pausing, resuming and every skip are audited; a started run's `agent.run_requested` entry names the pipeline version and rule, and the run keeps them (`AgentRun.trigger`).
- A case's stage is the stage of the last rule that started a run. The engine runs only with the agent runner (`TRIMTAB_RUNNER`); `TRIMTAB_PIPELINE=off` turns it off, `TRIMTAB_PIPELINE_FILE` picks the file, and the server refuses to start if the file names an agent without a role definition. `trimtab pipeline check` validates the file.
- One pipeline applies to all cases. Several pipelines, chosen per case, come when a second one exists.

## Consequences

- Unexpected turns (a second customer mail, a rejected draft) are handled by the same rules instead of special paths.
- What a pipeline will do next is less visible than in a drawn workflow. The console shows each case's events and the rule that fired for each run, and `trimtab pipeline check` validates a file against the known events and roles.
- Pipelines and policies are separate files with separate concerns: the pipeline says who acts, the policy says what they may do.
