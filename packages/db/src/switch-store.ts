import { ConflictError, SWITCH_NAMES, type Actor, type ActorType, type SwitchName, type Switches } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface SwitchRow {
  name: SwitchName;
  engaged: boolean;
  reason: string | null;
  changed_by_type: ActorType;
  changed_by_id: string;
  changed_at: Date;
}

/** The kill switches as they are now (ADR 0014). Works inside a transaction too. */
export async function getSwitches(db: Pool | PoolClient): Promise<Switches> {
  const result = await db.query<SwitchRow>('SELECT * FROM switches WHERE engaged');
  const switches = Object.fromEntries(SWITCH_NAMES.map((name) => [name, null])) as Switches;
  for (const row of result.rows) {
    switches[row.name] = { by: { type: row.changed_by_type, id: row.changed_by_id }, at: row.changed_at.toISOString(), reason: row.reason ?? '' };
  }
  return switches;
}

/**
 * Engages (with a reason) or releases a kill switch, audited as `switch.engaged` / `switch.released`.
 * Flipping a switch to the state it is in is a ConflictError, so two people can't both believe they did it.
 */
export async function setSwitch(pool: Pool, name: SwitchName, engaged: boolean, by: Actor, reason: string | null): Promise<void> {
  await withTransaction(pool, async (client) => {
    const current = await client.query<{ engaged: boolean }>('SELECT engaged FROM switches WHERE name = $1 FOR UPDATE', [name]);
    if ((current.rows[0]?.engaged ?? false) === engaged) throw new ConflictError(`The ${name} switch is already ${engaged ? 'engaged' : 'released'}`);
    await client.query(
      `INSERT INTO switches (name, engaged, reason, changed_by_type, changed_by_id, changed_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (name) DO UPDATE SET engaged = $2, reason = $3, changed_by_type = $4, changed_by_id = $5, changed_at = now()`,
      [name, engaged, reason, by.type, by.id],
    );
    await appendAudit(client, {
      actor: by,
      eventType: engaged ? 'switch.engaged' : 'switch.released',
      subject: { type: 'switch', id: name },
      payload: reason ? { reason } : {},
    });
  });
}
