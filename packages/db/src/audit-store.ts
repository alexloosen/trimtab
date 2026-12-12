import { randomUUID } from 'node:crypto';
import {
  CHAIN_START,
  GENESIS_HASH,
  redactSecretsInPayload,
  sealEntry,
  verifyChain,
  type Actor,
  type ActorType,
  type AuditEntry,
  type AuditSubject,
  type ChainCheck,
  type ChainCursor,
  type JsonObject,
} from '@trimtab/core';
import type { Pool, PoolClient } from './pool.ts';


export interface AuditInput {
  actor: Actor;
  eventType: string;
  subject: AuditSubject;
  caseId?: string | null;
  policyVersion?: string | null;
  payload: JsonObject;
}

/** A row of audit_entries; with toAuditEntry for stores that read entries with their own query. */
export interface AuditRow {
  seq: string;
  id: string;
  occurred_at: Date;
  actor_type: ActorType;
  actor_id: string;
  event_type: string;
  subject_type: string;
  subject_id: string;
  case_id: string | null;
  policy_version: string | null;
  payload: JsonObject;
  prev_hash: string;
  hash: string;
}

export function toAuditEntry(row: AuditRow): AuditEntry {
  return {
    seq: Number(row.seq),
    id: row.id,
    occurredAt: row.occurred_at.toISOString(),
    actor: { type: row.actor_type, id: row.actor_id },
    eventType: row.event_type,
    subject: { type: row.subject_type, id: row.subject_id },
    caseId: row.case_id,
    policyVersion: row.policy_version,
    payload: row.payload,
    prevHash: row.prev_hash,
    hash: row.hash,
  };
}

/**
 * Appends one entry to the chain. Must run inside a transaction (see withTransaction):
 * the advisory lock that serializes writers is held until that transaction ends, and the
 * entry is only kept if the change it records is committed with it.
 */
export async function appendAudit(client: PoolClient, input: AuditInput): Promise<AuditEntry> {
  // Per schema, so each tenant's chain has its own writer lock (ADR 0021).
  await client.query("SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':audit'))");
  const last = await client.query<{ seq: string; hash: string }>(
    'SELECT seq, hash FROM audit_entries ORDER BY seq DESC LIMIT 1',
  );
  const previous = last.rows[0];
  const entry = sealEntry(
    {
      seq: previous ? Number(previous.seq) + 1 : 1,
      id: randomUUID(),
      occurredAt: new Date().toISOString(),
      actor: input.actor,
      eventType: input.eventType,
      subject: input.subject,
      caseId: input.caseId ?? null,
      policyVersion: input.policyVersion ?? null,
      payload: redactSecretsInPayload({ target: {}, payload: input.payload }).payload,
    },
    previous?.hash ?? GENESIS_HASH,
  );
  await client.query(
    `INSERT INTO audit_entries
       (seq, id, occurred_at, actor_type, actor_id, event_type, subject_type, subject_id,
        case_id, policy_version, payload, prev_hash, hash)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      entry.seq,
      entry.id,
      entry.occurredAt,
      entry.actor.type,
      entry.actor.id,
      entry.eventType,
      entry.subject.type,
      entry.subject.id,
      entry.caseId,
      entry.policyVersion,
      JSON.stringify(entry.payload),
      entry.prevHash,
      entry.hash,
    ],
  );
  return entry;
}

export interface AuditQuery {
  afterSeq?: number;
  beforeSeq?: number;
  order?: 'asc' | 'desc';
  limit?: number;
  caseId?: string;
  eventType?: string;
  actorId?: string;
}

export async function readAudit(pool: Pool | PoolClient, query: AuditQuery = {}): Promise<AuditEntry[]> {
  const direction = query.order === 'desc' ? 'DESC' : 'ASC';
  const result = await pool.query<AuditRow>(
    `SELECT * FROM audit_entries
     WHERE seq > $1
       AND ($2::bigint IS NULL OR seq < $2)
       AND ($3::uuid IS NULL OR case_id = $3)
       AND ($4::text IS NULL OR event_type = $4)
       AND ($5::text IS NULL OR actor_id = $5)
     ORDER BY seq ${direction}
     LIMIT $6`,
    [
      query.afterSeq ?? 0,
      query.beforeSeq ?? null,
      query.caseId ?? null,
      query.eventType ?? null,
      query.actorId ?? null,
      query.limit ?? 100,
    ],
  );
  return result.rows.map(toAuditEntry);
}

/**
 * Verifies the chain in batches, from the start or from a known-good cursor (e.g. the last anchor).
 * `checked` counts all entries checked before a failure.
 */
export async function verifyAudit(pool: Pool, start: ChainCursor = CHAIN_START, batchSize = 1000): Promise<ChainCheck> {
  let cursor = start;
  let checked = 0;
  for (;;) {
    const batch = await readAudit(pool, { afterSeq: cursor.nextSeq - 1, limit: batchSize });
    if (batch.length === 0) return { ok: true, checked, cursor };
    const result = verifyChain(batch, cursor);
    checked += result.checked;
    if (!result.ok) return { ...result, checked };
    cursor = result.cursor;
  }
}

/** The newest entry's number and hash, or null for an empty log. */
export async function getAuditHead(pool: Pool): Promise<{ seq: number; hash: string } | null> {
  const result = await pool.query<{ seq: string; hash: string }>('SELECT seq, hash FROM audit_entries ORDER BY seq DESC LIMIT 1');
  const row = result.rows[0];
  return row ? { seq: Number(row.seq), hash: row.hash } : null;
}

/** The stored hashes of the given entries; entries that don't exist are missing from the map. */
export async function getAuditHashes(pool: Pool, seqs: number[]): Promise<Map<number, string>> {
  const result = await pool.query<{ seq: string; hash: string }>('SELECT seq, hash FROM audit_entries WHERE seq = ANY($1::bigint[])', [seqs]);
  return new Map(result.rows.map((row) => [Number(row.seq), row.hash]));
}
