# 0012. Pipelines as event rules that start agent runs

Status: Proposed
Date: 2026-11-24

## Context

The reference pipeline is a sequence of agent roles, but real cases don't follow a straight line: customers answer late or twice, approvers reject, reviews send work back. A rigid workflow engine (BPMN, step functions) would model every branch up front and still fail on the unexpected.

## Decision

- A pipeline is a YAML file in `pipelines/`, reviewed like policies. It is a list of **rules**: when an event happens on a case (and optional conditions hold), start a run of a given agent role with a given instruction.
- Events come from what Trimtab already records: `message.received`, `action.executed` (by type), `action.rejected`, `pr.merged`, `pr.review_commented`, `case.opened`.
- The pipeline doesn't hold state of its own: a case's stage is derived from its events and actions, which are in the database and the audit log already. A restart loses nothing.
- Agents decide within their step (e.g. whether a spec is clear enough); the pipeline only decides who acts next. Loops are bounded by budgets (ADR 0007) and a per-case limit on agent runs.
- A case's pipeline can be paused and resumed by an approver; paused cases start no runs.

## Consequences

- Unexpected turns (a second customer mail, a rejected draft) are handled by the same rules instead of special paths.
- What a pipeline will do next is less visible than in a drawn workflow. The console shows each case's events and the rule that fired for each run, and `trimtab pipeline check` validates a file against the known events and roles.
- Pipelines and policies are separate files with separate concerns: the pipeline says who acts, the policy says what they may do.
