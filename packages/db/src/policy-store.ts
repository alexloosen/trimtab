import { createHash } from 'node:crypto';
import { ConflictError, NotFoundError, type Actor, type ActorType, type PolicyVersion, type PolicyVersionWithSource } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface PolicyVersionRow {
  seq: string;
  policy_id: string;
  version: string;
  source: string;
  reason: string;
  activated_by_type: ActorType;
  activated_by_id: string;
  activated_at: Date;
}

function toPolicyVersion(row: PolicyVersionRow): PolicyVersion {
  return {
    seq: Number(row.seq),
    policyId: row.policy_id,
    version: row.version,
    reason: row.reason,
    activatedBy: { type: row.activated_by_type, id: row.activated_by_id },
    activatedAt: row.activated_at.toISOString(),
  };
}

function toPolicyVersionWithSource(row: PolicyVersionRow): PolicyVersionWithSource {
  return { ...toPolicyVersion(row), source: row.source };
}

/**
 * Proposals hold this lock shared while the policy rates them, activation holds it exclusively: a
 * new version waits for proposals in flight, and no proposal commits a decision under a version
 * that was replaced while it was being rated (ADR 0018).
 */
const POLICY_LOCK = "hashtext('policy')";

/**
 * The active policy as of this transaction, which can't be replaced before the transaction ends.
 * Null before any policy was activated.
 */
export async function activePolicyForDecision(client: PoolClient): Promise<PolicyVersionWithSource | null> {
  await client.query(`SELECT pg_advisory_xact_lock_shared(${POLICY_LOCK})`);
  return activePolicyVersion(client);
}

/** The active policy (the newest version); null before any policy was activated. */
export async function activePolicyVersion(db: Pool | PoolClient): Promise<PolicyVersionWithSource | null> {
  const result = await db.query<PolicyVersionRow>('SELECT * FROM policy_versions ORDER BY seq DESC LIMIT 1');
  return result.rows[0] ? toPolicyVersionWithSource(result.rows[0]) : null;
}

/** The active version's number, to tell cheaply whether a cached policy is still current; 0 before any. */
export async function activePolicySeq(db: Pool | PoolClient): Promise<number> {
  const result = await db.query<{ seq: string | null }>('SELECT max(seq) AS seq FROM policy_versions');
  return Number(result.rows[0]?.seq ?? 0);
}

export async function getPolicyVersion(pool: Pool, seq: number): Promise<PolicyVersionWithSource> {
  const result = await pool.query<PolicyVersionRow>('SELECT * FROM policy_versions WHERE seq = $1', [seq]);
  if (!result.rows[0]) throw new NotFoundError('Policy version', String(seq));
  return toPolicyVersionWithSource(result.rows[0]);
}

/** Every version ever activated, newest (the active one) first. */
export async function listPolicyVersions(pool: Pool): Promise<PolicyVersion[]> {
  const result = await pool.query<PolicyVersionRow>(
    'SELECT seq, policy_id, version, reason, activated_by_type, activated_by_id, activated_at FROM policy_versions ORDER BY seq DESC',
  );
  return result.rows.map(toPolicyVersion);
}

export interface ActivatePolicyInput {
  policyId: string;
  /** The version the policy engine derives from the source. */
  version: string;
  source: string;
  reason: string;
  by: Actor;
  /**
   * The version this one replaces, as the caller saw it: null for the first policy. If another
   * version was activated in the meantime, activation is refused with a ConflictError rather than
   * overwriting a change the caller hasn't seen.
   */
  replaces: number | null;
}

/**
 * Makes a parsed and validated policy source the active policy, audited as `policy.activated` in the
 * same transaction. The audit entry keeps the source's hash; the source itself is kept here.
 */
export async function activatePolicy(pool: Pool, input: ActivatePolicyInput): Promise<PolicyVersionWithSource> {
  return withTransaction(pool, async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(${POLICY_LOCK})`);
    const current = await activePolicyVersion(client);
    if ((current?.seq ?? null) !== input.replaces) {
      throw new ConflictError(
        current
          ? `The active policy is ${current.version} (version ${current.seq}), not the one this change was based on`
          : 'No policy is active yet, so there is nothing to replace',
      );
    }
    const inserted = await client.query<PolicyVersionRow>(
      `INSERT INTO policy_versions (policy_id, version, source, reason, activated_by_type, activated_by_id)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [input.policyId, input.version, input.source, input.reason, input.by.type, input.by.id],
    );
    const activated = toPolicyVersionWithSource(inserted.rows[0]!);
    await appendAudit(client, {
      actor: input.by,
      eventType: 'policy.activated',
      subject: { type: 'policy', id: input.policyId },
      policyVersion: activated.version,
      payload: {
        seq: activated.seq,
        replaces: current?.version ?? null,
        sourceSha256: createHash('sha256').update(input.source, 'utf8').digest('hex'),
        reason: input.reason,
      },
    });
    return activated;
  });
}
