# 0017. Compensations come from connectors; rollback per case

Status: Accepted (implemented in phase 3, work package 5)
Date: 2026-11-24

## Context

The risk model promises that T1 actions are reversible and run "with a compensation registered" (concepts, risk tiers). So far an agent may send a free-form `compensation` with its proposal, and nothing ever executes it. A compensation an agent writes can be wrong, and one nobody executes is no safeguard.

## Decision

- **The connector that carries out an action type knows how to undo it.** Connectors get an optional `compensate(action, result)`. Undoing uses what the execution recorded, so it targets exactly what happened: `git.push` puts the branch back to its previous commit, or deletes it if it was new (the result records the previous commit); `pr.open` closes the pull request; `pr.comment` deletes the comment; `mail.draft` deletes the draft; simulated actions are undone in the outbox. `mail.send`, `pr.merge` and deployments have none: their tier says so.
- **Undoing is itself an action**, of the type `<type>.undo`, proposed by the person who asks for it (or the rollback), rated by the policy (undo rules can be stricter than the original), executed by the executor and audited like any other. Nothing is undone outside the gateway.
- **Rollback per case**: an approver rolls back a case. Trimtab lists its executed actions newest first, proposes an undo for each one that has a compensation, and names the ones that can't be undone, so a person sees what stays. The case's pipeline is paused first.
- The agent's `compensation` field remains as the agent's own note ("how I would undo this"), shown to approvers, but it is no longer called a compensation in the console: it is a suggestion.
- The policy can require a compensation: an action type whose connector has none can't be rated below T2.

**As built.** Connectors declare `undoableTypes` and implement `compensate(original)`; the catalog adds a `<type>.undo` type for each (target `actionId`, no payload). Undo actions need an agent, since every action has one and paused agents' actions don't run: Trimtab's own agent `trimtab` proposes them, with no usable token, and the person is recorded as `requestedBy` and as the proposal's actor. The policy learns whether a type can be undone from the catalog (`Proposal.reversible`), so the package stays pure; a T1 rating of an irreversible type becomes T2 with the reason saying why. A rejected or failed undo can be tried again; one in progress or done can't be repeated. The agent's `compensation` field remains as its note.

## Consequences

- "T1 means reversible" becomes something the system enforces, not a convention.
- Undoing can fail (e.g. the branch moved on). The undo action then fails like any action, with the reason; nothing is retried behind the person's back.
