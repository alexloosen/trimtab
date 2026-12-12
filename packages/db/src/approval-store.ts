import { randomUUID } from 'node:crypto';
import type { Actor } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool } from './pool.ts';

/** An open request to one approver to decide one action by replying to a mail. */
export interface ApprovalRequest {
  revision: number | null;
  id: string;
  actionId: string;
  userId: string;
  messageId: string;
  expiresAt: string;
  usedAt: string | null;
}

interface ApprovalRequestRow {
  revision: number | null;
  id: string;
  action_id: string;
  user_id: string;
  message_id: string;
  expires_at: Date;
  used_at: Date | null;
}

function toRequest(row: ApprovalRequestRow): ApprovalRequest {
  return {
    id: row.id,
    revision: row.revision,
    actionId: row.action_id,
    userId: row.user_id,
    messageId: row.message_id,
    expiresAt: row.expires_at.toISOString(),
    usedAt: row.used_at?.toISOString() ?? null,
  };
}

export interface CreateApprovalRequestInput {
  revision: number;
  actionId: string;
  caseId: string;
  userId: string;
  codeHash: string;
  messageId: string;
  expiresAt: Date;
  by: Actor;
}

/** Records that an approver was asked by mail; audited as `approval.requested`. */
export async function createApprovalRequest(pool: Pool, input: CreateApprovalRequestInput): Promise<ApprovalRequest> {
  return withTransaction(pool, async (client) => {
    const inserted = await client.query<ApprovalRequestRow>(
      `INSERT INTO approval_requests (id, action_id, user_id, code_hash, message_id, expires_at, revision)
       VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (action_id, user_id) DO UPDATE SET
         code_hash = excluded.code_hash, message_id = excluded.message_id, expires_at = excluded.expires_at,
         created_at = now(), used_at = NULL, revision = excluded.revision
       WHERE approval_requests.revision IS NULL OR approval_requests.revision <= excluded.revision
       RETURNING *`,
      [randomUUID(), input.actionId, input.userId, input.codeHash, input.messageId, input.expiresAt, input.revision],
    );
    const row = inserted.rows[0];
    if (!row) throw new Error('An approval request already exists for a newer revision');
    const request = toRequest(row);
    await appendAudit(client, {
      actor: input.by,
      eventType: 'approval.requested',
      subject: { type: 'action', id: input.actionId },
      caseId: input.caseId,
      payload: { userId: input.userId, channel: 'email', expiresAt: request.expiresAt },
    });
    return request;
  });
}

export async function findApprovalRequestByCodeHash(pool: Pool, codeHash: string): Promise<ApprovalRequest | null> {
  const result = await pool.query<ApprovalRequestRow>('SELECT * FROM approval_requests WHERE code_hash = $1', [codeHash]);
  const row = result.rows[0];
  return row ? toRequest(row) : null;
}

/** Whether a Message-ID belongs to a notification Trimtab sent (a copy that came back into the mailbox). */
export async function isApprovalNotification(pool: Pool, messageId: string): Promise<boolean> {
  const result = await pool.query('SELECT 1 FROM approval_requests WHERE message_id = $1', [messageId]);
  return (result.rowCount ?? 0) > 0;
}

/** Marks a request used, once: returns false if it was used already (a second reply loses). */
export async function useApprovalRequest(pool: Pool, id: string): Promise<boolean> {
  const result = await pool.query('UPDATE approval_requests SET used_at = now() WHERE id = $1 AND used_at IS NULL', [id]);
  return (result.rowCount ?? 0) > 0;
}

export interface RefusedReplyInput {
  /** The action the reply was about, if the code identified one. */
  actionId: string | null;
  caseId: string | null;
  from: string;
  messageId: string;
  reason: string;
  by: Actor;
}

/** A reply that looked like a decision but wasn't accepted; audited, so attempts are visible. */
export async function recordRefusedReply(pool: Pool, input: RefusedReplyInput): Promise<void> {
  await withTransaction(pool, async (client) => {
    await appendAudit(client, {
      actor: input.by,
      eventType: 'approval.reply_refused',
      subject: input.actionId ? { type: 'action', id: input.actionId } : { type: 'message', id: input.messageId },
      caseId: input.caseId,
      payload: { from: input.from, messageId: input.messageId, reason: input.reason },
    });
  });
}

export interface ChatApprovalNoticeInput {
  actionId: string;
  caseId: string;
  channel: 'slack' | 'teams';
  interactive: boolean;
  by: Actor;
}

/** Records that a Slack or Teams approval card was delivered; audited as `approval.requested`. */
export async function recordChatApprovalSent(pool: Pool, input: ChatApprovalNoticeInput): Promise<void> {
  await withTransaction(pool, async (client) => {
    await appendAudit(client, {
      actor: input.by,
      eventType: 'approval.requested',
      subject: { type: 'action', id: input.actionId },
      caseId: input.caseId,
      payload: { channel: input.channel, interactive: input.interactive },
    });
  });
}

export interface RefusedChatApprovalInput {
  actionId: string | null;
  caseId: string | null;
  channel: 'slack' | 'teams';
  externalUserId: string | null;
  reason: string;
  by: Actor;
}

/** A chat interaction that was refused (unmapped user, insufficient role, T3 console-only, etc.). */
export async function recordRefusedChatApproval(pool: Pool, input: RefusedChatApprovalInput): Promise<void> {
  await withTransaction(pool, async (client) => {
    await appendAudit(client, {
      actor: input.by,
      eventType: 'approval.chat_refused',
      subject: input.actionId ? { type: 'action', id: input.actionId } : { type: 'chat', id: input.channel },
      caseId: input.caseId,
      payload: {
        channel: input.channel,
        ...(input.externalUserId ? { externalUserId: input.externalUserId } : {}),
        reason: input.reason,
      },
    });
  });
}
