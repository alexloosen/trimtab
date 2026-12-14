import { createHash, randomUUID } from 'node:crypto';
import { redactSensitiveText, type Actor, type Case, type Message, type MessageDirection } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { findCaseByNumber, getCase, insertCase } from './case-action-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface MessageRow {
  id: string;
  case_id: string;
  direction: MessageDirection;
  message_id: string;
  in_reply_to: string | null;
  references: string[];
  from_address: string;
  from_name: string | null;
  to_addresses: string[];
  subject: string;
  text_body: string;
  sent_at: Date;
}

function toMessage(row: MessageRow): Message {
  return {
    id: row.id,
    caseId: row.case_id,
    direction: row.direction,
    messageId: row.message_id,
    inReplyTo: row.in_reply_to,
    references: row.references,
    from: { address: row.from_address, name: row.from_name },
    to: row.to_addresses,
    subject: row.subject,
    text: row.text_body,
    sentAt: row.sent_at.toISOString(),
  };
}

/** A message as it arrives, before it belongs to a case. */
export interface IncomingMessage {
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  from: { address: string; name: string | null };
  to: string[];
  subject: string;
  text: string;
  sentAt: Date;
}

export interface ReceiveResult {
  message: Message;
  case: Case;
  /** Whether the message opened a new case or continued an existing one. */
  openedCase: boolean;
}

function storedMessage(message: IncomingMessage): IncomingMessage {
  return {
    ...message,
    from: { ...message.from, name: message.from.name && redactSensitiveText(message.from.name) },
    subject: redactSensitiveText(message.subject),
    text: redactSensitiveText(message.text),
  };
}

/** Thrown inside the transaction when a concurrent import stored the same message first. */
class DuplicateMessage extends Error {}

const CASE_REFERENCE = /\[TT-(\d+)\]/i;

/** The case an incoming message continues: by the messages it references, then by `[TT-n]` in its subject. */
async function findThread(client: PoolClient, message: IncomingMessage): Promise<Case | null> {
  const referenced = [message.inReplyTo, ...message.references].filter((id): id is string => Boolean(id));
  if (referenced.length > 0) {
    const result = await client.query<{ case_id: string }>(
      'SELECT case_id FROM messages WHERE message_id = ANY($1::text[]) ORDER BY sent_at DESC LIMIT 1',
      [referenced],
    );
    const caseId = result.rows[0]?.case_id;
    if (caseId) return getCase(client, caseId);
  }
  const number = CASE_REFERENCE.exec(message.subject)?.[1];
  return number ? findCaseByNumber(client, Number(number)) : null;
}

/**
 * Stores an incoming message in its case, opening a new case if it continues none. Returns null if
 * the message was stored before (same Message-ID), so importing twice is harmless.
 * The audit entry records sender, subject and a hash of the body, not the body itself (ADR 0009).
 */
export async function receiveMessage(pool: Pool, message: IncomingMessage, by: Actor): Promise<ReceiveResult | null> {
  message = storedMessage(message);
  return withTransaction(pool, async (client) => {
    const known = await client.query('SELECT 1 FROM messages WHERE message_id = $1', [message.messageId]);
    if (known.rowCount) return null;

    const thread = await findThread(client, message);
    const caseOfMessage = thread ?? (await insertCase(client, { title: message.subject || '(no subject)', source: 'mail', openedBy: by }));

    const inserted = await client.query<MessageRow>(
      `INSERT INTO messages (id, case_id, direction, message_id, in_reply_to, "references", from_address, from_name,
                             to_addresses, subject, text_body, sent_at)
       VALUES ($1, $2, 'in', $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (message_id) DO NOTHING
       RETURNING *`,
      [
        randomUUID(),
        caseOfMessage.id,
        message.messageId,
        message.inReplyTo,
        message.references,
        message.from.address,
        message.from.name,
        message.to,
        message.subject,
        message.text,
        message.sentAt,
      ],
    );
    const row = inserted.rows[0];
    // A concurrent import of the same message won the race; this transaction rolls back its case.
    if (!row) throw new DuplicateMessage();
    const stored = toMessage(row);

    await appendAudit(client, {
      actor: by,
      eventType: 'message.received',
      subject: { type: 'message', id: stored.id },
      caseId: caseOfMessage.id,
      payload: {
        from: stored.from.address,
        subject: stored.subject,
        messageId: stored.messageId,
        bodySha256: createHash('sha256').update(stored.text, 'utf8').digest('hex'),
        openedCase: !thread,
      },
    });
    return { message: stored, case: caseOfMessage, openedCase: !thread };
  }).catch((error: unknown) => {
    if (error instanceof DuplicateMessage) return null;
    throw error;
  });
}

/**
 * Files a mail Trimtab sent into its case's conversation, audited as `message.sent` (body hashed,
 * like incoming mail). Idempotent per Message-ID, so a retried execution doesn't file it twice.
 */
export async function recordOutgoingMessage(pool: Pool, caseId: string, message: IncomingMessage, by: Actor): Promise<void> {
  message = storedMessage(message);
  await withTransaction(pool, async (client) => {
    const inserted = await client.query<MessageRow>(
      `INSERT INTO messages (id, case_id, direction, message_id, in_reply_to, "references", from_address, from_name,
                             to_addresses, subject, text_body, sent_at)
       VALUES ($1, $2, 'out', $3, $4, $5, $6, $7, $8, $9, $10, $11)
       ON CONFLICT (message_id) DO NOTHING
       RETURNING *`,
      [
        randomUUID(),
        caseId,
        message.messageId,
        message.inReplyTo,
        message.references,
        message.from.address,
        message.from.name,
        message.to,
        message.subject,
        message.text,
        message.sentAt,
      ],
    );
    const row = inserted.rows[0];
    if (!row) return;
    await appendAudit(client, {
      actor: by,
      eventType: 'message.sent',
      subject: { type: 'message', id: row.id },
      caseId,
      payload: {
        to: message.to,
        subject: message.subject,
        messageId: message.messageId,
        bodySha256: createHash('sha256').update(message.text, 'utf8').digest('hex'),
      },
    });
  });
}

export interface ObservedIssueComment {
  repo: string;
  issue: number;
  commentId: number;
  author: string;
  body: string;
  url: string;
  occurredAt: Date;
  fromTrimtab: boolean;
  actionId?: string;
}

/**
 * Records a GitHub issue comment into its case's conversation and audits it as `issue.comment`.
 * Idempotent per comment ID so repeated polls never duplicate comments or audit entries.
 */
export async function recordIssueComment(pool: Pool, caseId: string, comment: ObservedIssueComment, by: Actor): Promise<Message | null> {
  comment = { ...comment, body: redactSensitiveText(comment.body) };
  return withTransaction(pool, async (client) => {
    const messageId = `github:${comment.repo}#${comment.issue}:comment:${comment.commentId}`;
    const inserted = await client.query<MessageRow>(
      `INSERT INTO messages (id, case_id, direction, message_id, in_reply_to, "references", from_address, from_name,
                             to_addresses, subject, text_body, sent_at)
       VALUES ($1, $2, $3, $4, NULL, '{}', $5, NULL, $6, $7, $8, $9)
       ON CONFLICT (message_id) DO NOTHING
       RETURNING *`,
      [
        randomUUID(),
        caseId,
        comment.fromTrimtab ? 'out' : 'in',
        messageId,
        comment.author,
        [comment.repo],
        `${comment.repo}#${comment.issue}`,
        comment.body,
        comment.occurredAt,
      ],
    );
    const row = inserted.rows[0];
    if (!row) return null;
    const stored = toMessage(row);
    await appendAudit(client, {
      actor: by,
      eventType: 'issue.comment',
      subject: { type: 'message', id: stored.id },
      caseId,
      payload: {
        repo: comment.repo,
        issue: comment.issue,
        commentId: comment.commentId,
        author: comment.author,
        fromTrimtab: comment.fromTrimtab,
        ...(comment.actionId ? { actionId: comment.actionId } : {}),
        url: comment.url,
        bodySha256: createHash('sha256').update(comment.body, 'utf8').digest('hex'),
      },
    });
    return stored;
  });
}

/**
 * Records a human steering note on a case so agents read it via `case_messages` and pipelines can
 * react to `case.noted`. Audited as `case.note` in the same transaction.
 */
export async function recordHumanNote(
  pool: Pool,
  caseId: string,
  note: { text: string; authorName: string },
  by: Actor,
): Promise<Message> {
  return withTransaction(pool, async (client) => {
    await getCase(client, caseId);
    const id = randomUUID();
    const messageId = `steering:${id}`;
    const inserted = await client.query<MessageRow>(
      `INSERT INTO messages (id, case_id, direction, message_id, in_reply_to, "references", from_address, from_name,
                             to_addresses, subject, text_body, sent_at)
       VALUES ($1, $2, 'in', $3, NULL, '{}', $4, $5, '{}', 'Steering note', $6, now())
       RETURNING *`,
      [id, caseId, messageId, by.id, redactSensitiveText(note.authorName), redactSensitiveText(note.text)],
    );
    const stored = toMessage(inserted.rows[0]!);
    await appendAudit(client, {
      actor: by,
      eventType: 'case.note',
      subject: { type: 'message', id: stored.id },
      caseId,
      payload: {
        author: by.id,
        bodySha256: createHash('sha256').update(stored.text, 'utf8').digest('hex'),
      },
    });
    return stored;
  });
}

/**
 * A case's conversation, oldest first. Date headers only have second precision, so mails from the
 * same second are ordered by when Trimtab stored them.
 */
export async function listMessages(pool: Pool, caseId: string): Promise<Message[]> {
  const result = await pool.query<MessageRow>('SELECT * FROM messages WHERE case_id = $1 ORDER BY sent_at, created_at, id', [caseId]);
  return result.rows.map(toMessage);
}
