import { randomUUID } from 'node:crypto';
import { AuthenticationError, ConflictError, type Actor, type ChatChannel } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface LinkSession {
  userId: string;
  sessionHash: string;
}

interface Challenge {
  id: string;
  channel: ChatChannel;
  external_id: string | null;
  expires_at: Date;
}

async function lockSession(client: PoolClient, session: LinkSession, channel: ChatChannel) {
  const account = await client.query<{ linked: boolean }>(
    `SELECT CASE WHEN $2='slack' THEN verified_slack_id ELSE verified_teams_id END IS NOT NULL AS linked
     FROM users WHERE id=$1 AND status='active' FOR UPDATE`, [session.userId, channel],
  );
  const valid = await client.query(
    'SELECT 1 FROM sessions WHERE token_hash=$1 AND user_id=$2 AND expires_at>clock_timestamp() FOR SHARE',
    [session.sessionHash, session.userId],
  );
  if (!account.rowCount || !valid.rowCount) throw new AuthenticationError('Sign in again before linking chat');
  if (account.rows[0]?.linked) throw new ConflictError('Remove the current chat link before replacing it');
}

export async function pendingChatLinks(pool: Pool, session: LinkSession) {
  const rows = await pool.query<Challenge>(
    `SELECT id, channel, external_id, expires_at FROM chat_link_challenges
     WHERE user_id=$1 AND session_hash=$2 AND expires_at>now()`, [session.userId, session.sessionHash],
  );
  return new Map(rows.rows.map(row => [row.channel, {
    id: row.id, externalUserId: row.external_id, expiresAt: row.expires_at.toISOString(),
  }]));
}

export async function startChatLink(pool: Pool, session: LinkSession, channel: ChatChannel, codeHash: string) {
  return withTransaction(pool, async client => {
    await lockSession(client, session, channel);
    const id = randomUUID();
    const saved = await client.query<Challenge>(
      `INSERT INTO chat_link_challenges(id,user_id,channel,session_hash,code_hash,expires_at)
       VALUES ($1,$2,$3,$4,$5,now()+interval '5 minutes')
       ON CONFLICT (user_id,channel) DO UPDATE SET id=excluded.id, session_hash=excluded.session_hash,
         code_hash=excluded.code_hash, expires_at=excluded.expires_at, external_id=NULL RETURNING expires_at`,
      [id, session.userId, channel, session.sessionHash, codeHash],
    );
    const row = saved.rows[0];
    if (!row) throw new Error('Failed to create a chat challenge');
    await appendAudit(client, {
      actor: { type: 'human', id: session.userId }, eventType: 'user.chat_link_requested',
      subject: { type: 'user', id: session.userId }, payload: { channel, id },
    });
    return { id, expiresAt: row.expires_at.toISOString() };
  });
}

/** A signed sender can supply evidence once. Only the original console session can grant authority. */
export async function proveChatLink(pool: Pool, channel: ChatChannel, codeHash: string, externalId: string) {
  await withTransaction(pool, async client => {
    const saved = await client.query<{ id: string; user_id: string }>(
      `UPDATE chat_link_challenges c SET external_id=$3 FROM sessions s
       WHERE c.channel=$1 AND c.code_hash=$2 AND c.external_id IS NULL AND c.expires_at>clock_timestamp()
       AND c.session_hash=s.token_hash AND s.expires_at>clock_timestamp() RETURNING c.id,c.user_id`,
      [channel, codeHash, externalId],
    );
    const challenge = saved.rows[0];
    if (!challenge) throw new ConflictError('Request a new chat code in Account');
    await appendAudit(client, {
      actor: { type: 'system', id: channel }, eventType: 'user.chat_link_proved',
      subject: { type: 'user', id: challenge.user_id }, payload: { channel, id: challenge.id },
    });
  });
}

export async function confirmChatLink(pool: Pool, session: LinkSession, channel: ChatChannel, id: string) {
  await withTransaction(pool, async client => {
    await lockSession(client, session, channel);
    const confirmed = await client.query<{ external_id: string }>(
      `DELETE FROM chat_link_challenges WHERE user_id=$1 AND channel=$2 AND session_hash=$3 AND id=$4
       AND external_id IS NOT NULL AND expires_at>clock_timestamp() RETURNING external_id`,
      [session.userId, channel, session.sessionHash, id],
    );
    const proof = confirmed.rows[0];
    if (!proof) throw new ConflictError('A current signed reply and the original session are required');
    try {
      await client.query(channel === 'slack'
        ? 'UPDATE users SET verified_slack_id=$2, updated_at=now() WHERE id=$1'
        : 'UPDATE users SET verified_teams_id=$2, updated_at=now() WHERE id=$1',
      [session.userId, proof.external_id]);
    } catch (error) {
      if ((error as { code?: string }).code === '23505') throw new ConflictError('This chat account is already linked');
      throw error;
    }
    await appendAudit(client, {
      actor: { type: 'human', id: session.userId }, eventType: 'user.chat_linked',
      subject: { type: 'user', id: session.userId }, payload: { channel, id },
    });
  });
}

export async function revokeChatLink(pool: Pool, userId: string, channel: ChatChannel, by: Actor) {
  await withTransaction(pool, async client => {
    // Serialize cancellation with a confirmation even when the account is still unlinked.
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE', [userId]);
    const removed = await client.query(channel === 'slack'
      ? 'UPDATE users SET verified_slack_id=NULL, updated_at=now() WHERE id=$1 AND verified_slack_id IS NOT NULL'
      : 'UPDATE users SET verified_teams_id=NULL, updated_at=now() WHERE id=$1 AND verified_teams_id IS NOT NULL', [userId]);
    const pending = await client.query('DELETE FROM chat_link_challenges WHERE user_id=$1 AND channel=$2', [userId, channel]);
    if (!removed.rowCount && !pending.rowCount) return;
    await appendAudit(client, {
      actor: by, eventType: removed.rowCount ? 'user.chat_unlinked' : 'user.chat_link_cancelled',
      subject: { type: 'user', id: userId }, payload: { channel },
    });
  });
}
