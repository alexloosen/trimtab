import { createHash } from 'node:crypto';
import type { Actor, ActorType } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool } from './pool.ts';

interface SettingRow {
  key: string;
  value: string | null;
  encrypted: Buffer | null;
  changed_by_type: ActorType;
  changed_by_id: string;
  changed_at: Date;
}

/** A setting made in the console (ADR 0031): a plain value, or a secret as the service encrypted it. */
export interface StoredSetting {
  key: string;
  content: { kind: 'plain'; value: string } | { kind: 'encrypted'; bytes: Buffer };
  changedBy: Actor;
  changedAt: string;
}

/** A change to one setting; null content removes it, so the environment or the tenant's file decides again. */
export interface SettingChange {
  key: string;
  content: StoredSetting['content'] | null;
}

function toSetting(row: SettingRow): StoredSetting {
  return {
    key: row.key,
    content: row.encrypted ? { kind: 'encrypted', bytes: row.encrypted } : { kind: 'plain', value: row.value ?? '' },
    changedBy: { type: row.changed_by_type, id: row.changed_by_id },
    changedAt: row.changed_at.toISOString(),
  };
}

export async function listSettings(pool: Pool): Promise<StoredSetting[]> {
  const result = await pool.query<SettingRow>('SELECT * FROM settings ORDER BY key');
  return result.rows.map(toSetting);
}

/** What the audit log keeps of a value: short ones as they are, documents as their hash, secrets not at all. */
function auditedValue(content: StoredSetting['content'] | null): Record<string, string | number | boolean | null> {
  if (content === null) return { removed: true };
  if (content.kind === 'encrypted') return { secret: true };
  if (content.value.length <= 200 && !content.value.includes('\n')) return { value: content.value };
  return { sha256: createHash('sha256').update(content.value, 'utf8').digest('hex'), length: content.value.length };
}

/** Saves the changes together, each audited as `setting.changed`. */
export async function saveSettings(pool: Pool, changes: readonly SettingChange[], by: Actor): Promise<void> {
  await withTransaction(pool, async (client) => {
    for (const change of changes) {
      if (change.content === null) {
        const removed = await client.query('DELETE FROM settings WHERE key = $1', [change.key]);
        if (removed.rowCount === 0) continue;
      } else {
        const plain = change.content.kind === 'plain' ? change.content.value : null;
        const encrypted = change.content.kind === 'encrypted' ? change.content.bytes : null;
        await client.query(
          `INSERT INTO settings (key, value, encrypted, changed_by_type, changed_by_id) VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (key) DO UPDATE SET value = $2, encrypted = $3, changed_by_type = $4, changed_by_id = $5, changed_at = now()`,
          [change.key, plain, encrypted, by.type, by.id],
        );
      }
      await appendAudit(client, {
        actor: by,
        eventType: 'setting.changed',
        subject: { type: 'setting', id: change.key },
        payload: auditedValue(change.content),
      });
    }
  });
}

/** Records that a person restarted the server to apply settings (ADR 0033), as `server.restart_requested`. */
export async function recordRestart(pool: Pool, by: Actor, pendingChanges: number): Promise<void> {
  await withTransaction(pool, async (client) => {
    await appendAudit(client, { actor: by, eventType: 'server.restart_requested', subject: { type: 'server', id: 'trimtab' }, payload: { pendingChanges } });
  });
}
