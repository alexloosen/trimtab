import type { AuditEntry } from '@trimtab/core';
import { readAudit, verifyAudit, type AuditQuery, type Pool } from '@trimtab/db';

export type ChainStatus =
  | { ok: true; checked: number; lastSeq: number; lastHash: string }
  | { ok: false; checked: number; seq: number; reason: string };

export interface AuditPage {
  entries: AuditEntry[];
  /** Pass as `afterSeq` to read the next page. */
  nextAfterSeq: number;
}

/** Read access to the audit log. Writing happens only inside the stores, with the change it records. */
export class AuditService {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async read(query: AuditQuery = {}): Promise<AuditPage> {
    const entries = await readAudit(this.#pool, query);
    return { entries, nextAfterSeq: entries.at(-1)?.seq ?? query.afterSeq ?? 0 };
  }

  async verify(): Promise<ChainStatus> {
    const result = await verifyAudit(this.#pool);
    return result.ok
      ? { ok: true, checked: result.checked, lastSeq: result.cursor.nextSeq - 1, lastHash: result.cursor.prevHash }
      : { ok: false, checked: result.checked, seq: result.seq, reason: result.reason };
  }
}
