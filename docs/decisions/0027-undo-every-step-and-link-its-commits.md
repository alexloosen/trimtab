# 0027. Every step can be undone, and links the commits it made

Status: Accepted (extends 0017)
Date: 2026-11-27

## Context

ADR 0017 let connectors undo what they could put back as it was: a push, a draft, a comment, an opened pull request. Those are exactly the steps a person could also undo by hand in a minute. The steps that matter when a case went wrong (a merge, a mail to the customer, a policy change) could not be undone at all, so rolling back a case left the important part as a manual task. A case's history also named pushes and merges, but not the commits behind them, so nobody could see in Trimtab which change an agent pushed when.

## Decision

- **Every action type that changes something has a way back.** A connector declares an undo method per type: what it does (`how`, shown before a person asks for it), whether it *restores* (puts things back as they were) or *answers* with a counter-action that leaves a trace, and what a person may add to it.
  - `pr.merge` is answered with a revert commit on the base branch, made in a temporary worktree on top of what the branch is now and pushed without force. A marker in the commit message (`Trimtab-Reverts-Action: <id>`) lets a retry find it instead of reverting twice. If the base branch changed so that the revert conflicts, the undo fails with that reason; nothing is pushed.
  - `mail.send` is answered with a retraction to the same recipient, threaded under the original and filed with the case. The person writes its text, or Trimtab sends a plain one.
  - `policy.change` is undone by activating the version it replaced again, as a new version, so the history keeps both. It fails if another version was activated since.
  - Reads (`mail.read`, n8n types marked `readOnly`) have *nothing to undo*, which is not the same as *can't be undone*.
  - n8n types are undone by their `undo` webhook, as before; `undoHow` and `undoRestores` describe it. A type without one stays *not possible*, and the console says so.
- **Only restoring undos make a type reversible** for the policy's rule that T1 means reversible. A retraction or a revert is no way back for what people already saw, so `mail.send` and `pr.merge` stay T2 or higher.
- **Counter-actions are rated like what they answer.** The shipped policy rates `mail.send.undo` and `pr.merge.undo` T2 and `policy.change.undo` T3, ahead of the general `**.undo` rule. A policy must keep `policy.change.undo` at T3 with a person deciding, like `policy.change` itself (ADR 0019). An active policy from before this rule existed would rate it as an ordinary undo, so Trimtab refuses to propose undoing a policy change until the active policy has the rule.
- **Rolling back to a step:** besides the whole case, an approver can roll a case back to before one executed action: that action and everything that took effect after it are undone, newest first. Reads are skipped; what can't be undone is named.
- **Commits are part of the record.** `git.push` records the commits it brought to the branch (at most 100, newest first), a merge the commit it made, and a revert its revert commit, each with repository, SHA, subject, author and commit time, and a link to GitHub where the remote has a web address. n8n workflows may report `commits` in their answer the same way. The case timeline and the undo list show them under the step that made them.

## Consequences

- A whole case, or the part of it after a wrong turn, can be taken back from one place, including its merge and its mails, each undo going through the policy and the audit log like any action.
- Counter-actions can fail where the world moved on (a conflicting change on main, a newer policy). They fail with the reason and can be tried again; Trimtab never forces.
- A retraction mail is new contact with the customer. It waits for a person under the shipped policy, and its text is the person's, not the agent's.
- Commit details come from Trimtab's own working copy at the time of the push, so they show what was pushed even if the branch is later rewritten or deleted.
