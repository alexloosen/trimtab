import { createHash } from 'node:crypto';
import { canonicalize, type JsonObject } from './canonical-json.ts';
import type { Actor } from './domain.ts';

/** prevHash of the first entry. */
export const GENESIS_HASH = '0'.repeat(64);

/** Bump when the hashed fields change, so old entries still verify with the old rule. */
const HASH_VERSION = 1;

export interface AuditSubject {
  type: string;
  id: string;
}

export interface AuditEntryContent {
  seq: number;
  id: string;
  /** ISO 8601 with milliseconds, UTC. */
  occurredAt: string;
  actor: Actor;
  /** Dotted name, e.g. `action.proposed`. */
  eventType: string;
  subject: AuditSubject;
  caseId: string | null;
  policyVersion: string | null;
  payload: JsonObject;
}

export interface AuditEntry extends AuditEntryContent {
  prevHash: string;
  hash: string;
}

export function computeEntryHash(content: AuditEntryContent, prevHash: string): string {
  const material = canonicalize({
    v: HASH_VERSION,
    seq: content.seq,
    id: content.id,
    occurredAt: content.occurredAt,
    actor: { type: content.actor.type, id: content.actor.id },
    eventType: content.eventType,
    subject: { type: content.subject.type, id: content.subject.id },
    caseId: content.caseId,
    policyVersion: content.policyVersion,
    payload: content.payload,
    prevHash,
  });
  return createHash('sha256').update(material, 'utf8').digest('hex');
}

export function sealEntry(content: AuditEntryContent, prevHash: string): AuditEntry {
  return { ...content, prevHash, hash: computeEntryHash(content, prevHash) };
}

/** Where the next entry has to continue the chain. */
export interface ChainCursor {
  nextSeq: number;
  prevHash: string;
}

export const CHAIN_START: ChainCursor = { nextSeq: 1, prevHash: GENESIS_HASH };

export type ChainCheck =
  | { ok: true; checked: number; cursor: ChainCursor }
  | { ok: false; checked: number; seq: number; reason: string };

/**
 * Checks that entries are numbered without gaps, that each links to its predecessor's hash
 * and that its own hash matches its content. Pass the returned cursor to continue in batches.
 *
 * Limitation: a chain whose newest entries were cut off is still a valid chain. Detecting that
 * needs the last hash anchored outside the database (planned, see docs/roadmap.md).
 */
export function verifyChain(entries: Iterable<AuditEntry>, start: ChainCursor = CHAIN_START): ChainCheck {
  let cursor = start;
  let checked = 0;
  for (const entry of entries) {
    if (entry.seq !== cursor.nextSeq) {
      return { ok: false, checked, seq: entry.seq, reason: `expected entry ${cursor.nextSeq}, found ${entry.seq}` };
    }
    if (entry.prevHash !== cursor.prevHash) {
      return { ok: false, checked, seq: entry.seq, reason: 'does not link to the previous entry' };
    }
    if (entry.hash !== computeEntryHash(entry, entry.prevHash)) {
      return { ok: false, checked, seq: entry.seq, reason: 'content does not match its hash' };
    }
    checked += 1;
    cursor = { nextSeq: entry.seq + 1, prevHash: entry.hash };
  }
  return { ok: true, checked, cursor };
}
