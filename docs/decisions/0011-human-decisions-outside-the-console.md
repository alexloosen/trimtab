# 0011. Editing before approving, and approving by email reply

Status: Accepted (implemented in phase 2, work packages 3 and 4)
Date: 2026-11-24

[ADR 0053](0053-data-boundary.md) replaces the embedded before and after bodies with hashes for new amendment events.

## Context

Two things make approvals practical: fixing an agent's draft instead of rejecting it, and deciding without opening the console. Both widen what a human decision can be, so both must stay as traceable as a click in the console.

## Decision

**Amending.** An approver can change a queued action's target and payload before approving it. The amended action is validated against the catalog and rated by the policy again; if the new rating is stricter (e.g. a different tier), the stricter one applies. `action.amended` records the original and the amended version and who amended it. The approval that follows is a separate step and entry. The agent sees the amendment through `action_status`.

**Approval by email reply.**
- Users have an email address. When an action is queued, approvers whose notification setting is on get an email with the action, its reasons and a one-time code in the subject.
- Replying with "approve" or "reject" (first word of the reply, optionally followed by a comment) decides, if the reply comes from that approver's address, carries an unused code for that action, and arrives before the action was decided otherwise.
- Email can be spoofed. The one-time code limits that to someone who can read the approver's mail. Therefore email decisions are only allowed for T2; T3 always needs the console. A policy can disable email decisions entirely.
- Email decisions are audited like console decisions, with `channel: email` and the message id.

**As built.** Codes are eight characters from an alphabet without look-alikes, stored as SHA-256, valid for 72 hours and once; each approver gets their own code. Replies are routed to the approval service before customer mail, so they never end up in a conversation. Mail from Trimtab's own address is always dropped, and confirmations carry no code, so Trimtab can't answer itself in a loop. Refused replies are audited as `approval.reply_refused` with the reason; a refusal is mailed only to the registered approver, never to the unknown sender. Email decisions can't yet be switched off in the policy: an organization that doesn't want them leaves notifications off or doesn't configure SMTP. A policy switch is added when a deployment needs it.

## Consequences

- Approvers can work from their phone's mail client.
- The email channel is weaker than a console session; the tier limit and the audit trail make that explicit, and organizations that require more can turn it off.
- Amending makes the approver co-author of the action. The audit log shows both versions, so responsibility stays visible.
