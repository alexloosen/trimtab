# 0009. Inbound mail opens and continues cases

Status: Accepted (implemented in phase 2, work package 1)
Date: 2026-11-24

## Context

The reference pipeline starts with a customer email and lives on replies. So far `mail.read` was an agent action, which leaves the most important question unanswered: who notices that a mail arrived, and which case does it belong to? Agents shouldn't poll mailboxes themselves; that would hand them credentials and an external effect outside the gateway.

## Decision

- Inbound mail is **ingress**, not an agent action. A mail watcher inside the server polls the configured mailbox over IMAP (`imapflow`), on an interval, and stores each new message in a `messages` table (direction, headers, text body, attachments' metadata), linked to a case.
- **Threading:** a message belongs to the case whose earlier message it references (`In-Reply-To`, `References`); failing that, to the case whose reference (`[TT-…]`) is in its subject; otherwise it opens a new case. Outgoing mail (ADR 0006 connector) always carries both, so customer replies find their case.
- Each stored message is audited (`message.received`, actor `system:mail`) and raises a case event that pipelines can react to (ADR 0012).
- Agents read a case's messages with a `case_messages` tool. `mail.read` remains for reading other mailboxes explicitly, governed like any action.
- Processed messages are flagged on the server (IMAP `\Seen` plus a Trimtab keyword), so a restart doesn't import them twice; the message id is unique in the table as a second guard.
- Development and tests use GreenMail in Docker (IMAP and SMTP), never a real mailbox.

## Consequences

- Cases now have a conversation, which the case page shows next to actions and the timeline.
- Mail content is personal data. It is stored in Trimtab's database, not in the audit log: the audit entry holds sender, subject and a hash of the body, so the right to erasure can be honoured without breaking the chain (ADR 0001).
- Polling adds latency of one interval; IMAP IDLE can replace it later behind the same watcher.
