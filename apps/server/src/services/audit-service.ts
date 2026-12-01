import { ConflictError, type AuditAnchor, type AuditEntry, type ChainStatus } from '@trimtab/core';
import { getAuditHashes, getAuditHead, readAudit, verifyAudit, type AuditQuery, type Pool } from '@trimtab/db';
import type { AnchorSink } from './anchor-sinks.ts';

export type { ChainStatus };

export interface AuditPage {
  entries: AuditEntry[];
  /** Pass as `afterSeq` to read the next ascending page. */
  nextAfterSeq: number;
  /** Pass as `beforeSeq` to read the next older page when `order=desc`. */
  nextBeforeSeq?: number;
}

export interface AnchoringOptions {
  /** How often to anchor the newest entry; it is also anchored when the server stops. */
  intervalMs: number;
  onError: (error: unknown) => void;
}

export const DEFAULT_ANCHORING_OPTIONS: AnchoringOptions = {
  intervalMs: 15 * 60_000,
  onError: (error) => console.error('Anchoring error:', error),
};

function formatTime(iso: string): string {
  return iso.replace('T', ' ').slice(0, 16) + ' UTC';
}

/**
 * Reading, verifying and anchoring the audit log. Writing entries happens only inside the stores,
 * with the change each entry records.
 */
export class AuditService {
  readonly #pool: Pool;
  readonly #anchors: AnchorSink;
  readonly #options: AnchoringOptions;
  #timer: ReturnType<typeof setInterval> | undefined;

  constructor(pool: Pool, anchors: AnchorSink, options: AnchoringOptions = DEFAULT_ANCHORING_OPTIONS) {
    this.#pool = pool;
    this.#anchors = anchors;
    this.#options = options;
  }

  get anchorLocation(): string {
    return this.#anchors.location;
  }

  async read(query: AuditQuery = {}): Promise<AuditPage> {
    const entries = await readAudit(this.#pool, query);
    if (query.order === 'desc') {
      return {
        entries,
        nextAfterSeq: entries[0]?.seq ?? query.afterSeq ?? 0,
        nextBeforeSeq: entries.at(-1)?.seq,
      };
    }
    return { entries, nextAfterSeq: entries.at(-1)?.seq ?? query.afterSeq ?? 0 };
  }

  /**
   * Verifies the hash chain, then every anchor against it. The chain alone detects changed,
   * removed and reordered entries; the anchors also detect cut-off newest entries and a chain
   * that was edited and completely re-hashed.
   */
  async verify(): Promise<ChainStatus> {
    const chain = await verifyAudit(this.#pool);
    if (!chain.ok) return { ok: false, checked: chain.checked, seq: chain.seq, reason: chain.reason };
    const lastSeq = chain.cursor.nextSeq - 1;

    const anchors = await this.#anchors.readAll();
    const hashes = await getAuditHashes(
      this.#pool,
      anchors.map((anchor) => anchor.seq),
    );
    for (const anchor of anchors) {
      if (anchor.seq > lastSeq) {
        return {
          ok: false,
          checked: chain.checked,
          seq: anchor.seq,
          reason: `the log ends at entry ${lastSeq}, but entry ${anchor.seq} was anchored on ${formatTime(anchor.anchoredAt)}: the newest entries are missing`,
        };
      }
      if (hashes.get(anchor.seq) !== anchor.hash) {
        return {
          ok: false,
          checked: chain.checked,
          seq: anchor.seq,
          reason: `the entry differs from its anchor of ${formatTime(anchor.anchoredAt)}: the log was rewritten`,
        };
      }
    }
    return {
      ok: true,
      checked: chain.checked,
      lastSeq,
      lastHash: chain.cursor.prevHash,
      latestAnchor: anchors.at(-1) ?? null,
      anchorsChecked: anchors.length,
    };
  }

  /**
   * Anchors the newest entry, if it is newer than the last anchor. Refuses if the entries since the
   * last anchor don't verify: anchoring a broken chain would make it look legitimate.
   */
  async anchorNow(): Promise<AuditAnchor | null> {
    const head = await getAuditHead(this.#pool);
    if (!head) return null;
    const previous = (await this.#anchors.readAll()).at(-1);
    if (previous && previous.seq >= head.seq) return null;

    const start = previous ? { nextSeq: previous.seq + 1, prevHash: previous.hash } : undefined;
    const check = await verifyAudit(this.#pool, start);
    if (!check.ok) throw new ConflictError(`Refusing to anchor: the audit log is broken at entry ${check.seq} (${check.reason})`);

    const anchor: AuditAnchor = { seq: check.cursor.nextSeq - 1, hash: check.cursor.prevHash, anchoredAt: new Date().toISOString() };
    await this.#anchors.append(anchor);
    return anchor;
  }

  /** Anchors now and then every `intervalMs`. */
  startAnchoring(): void {
    if (this.#timer) return;
    const run = () => this.anchorNow().catch(this.#options.onError);
    this.#timer = setInterval(run, this.#options.intervalMs);
    void run();
  }

  /** Stops the schedule and anchors one last time, so a clean shutdown leaves nothing unanchored. */
  async stopAnchoring(): Promise<void> {
    if (!this.#timer) return;
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.anchorNow().catch(this.#options.onError);
  }
}
