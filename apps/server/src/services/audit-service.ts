import { ConflictError, type AuditAnchor, type AuditStatus, type AuditEntry, type ChainStatus } from '@trimtab/core';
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

  #verificationTimer?: ReturnType<typeof setInterval>;
  #running?: Promise<ChainStatus>;
  #runningFull = false;
  #chain: ChainStatus | null = null;
  #checkedAt: string | null = null;
  #fullAt: string | null = null;
  #unavailable = false;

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

  async status(): Promise<AuditStatus> {
    if (!this.#chain && !this.#unavailable) {
      await this.refresh().catch(this.#options.onError);
    }
    const stale = !this.#checkedAt || Date.now() - Date.parse(this.#checkedAt) > 90_000;
    const state = this.#unavailable ? 'unavailable' : !this.#chain?.ok ? 'broken' : stale ? 'stale' : 'current';
    return { state, checkedAt: this.#checkedAt, fullAt: this.#fullAt, chain: this.#chain };
  }

  verify(): Promise<ChainStatus> {
    return this.refresh(true);
  }

  async refresh(forceFull = false): Promise<ChainStatus> {
    if (this.#running) {
      if (!forceFull || this.#runningFull) return this.#running;
      await this.#running;
      return this.verify();
    }
    const previous = this.#chain;
    const full = forceFull || !previous?.ok || !this.#fullAt || Date.now() - Date.parse(this.#fullAt) >= 3_600_000;
    this.#runningFull = full;
    this.#running = this.#check(full ? undefined : previous);
    try {
      this.#chain = await this.#running;
      this.#checkedAt = new Date().toISOString();
      if (full) this.#fullAt = this.#checkedAt;
      this.#unavailable = false;
      return this.#chain;
    } catch (error) {
      this.#unavailable = true;
      throw error;
    } finally {
      this.#running = undefined;
    }
  }

  /**
   * Verifies the hash chain, then every anchor against it. The chain alone detects changed,
   * removed and reordered entries; the anchors also detect cut-off newest entries and a chain
   * that was edited and completely re-hashed.
   */
  async #check(previous?: Extract<ChainStatus, { ok: true }>): Promise<ChainStatus> {
    if (previous?.lastSeq) {
      const hashes = await getAuditHashes(this.#pool, [previous.lastSeq]);
      if (hashes.get(previous.lastSeq) !== previous.lastHash) {
        return { ok: false, checked: 0, seq: previous.lastSeq, reason: 'previously verified head changed or disappeared' };
      }
    }
    const cursor = previous && { nextSeq: previous.lastSeq + 1, prevHash: previous.lastHash };
    const chain = await verifyAudit(this.#pool, cursor);
    if (!chain.ok) return { ok: false, checked: (previous?.lastSeq ?? 0) + chain.checked, seq: chain.seq, reason: chain.reason };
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
          checked: (previous?.lastSeq ?? 0) + chain.checked,
          seq: anchor.seq,
          reason: `the log ends at entry ${lastSeq}, but entry ${anchor.seq} was anchored on ${formatTime(anchor.anchoredAt)}: the newest entries are missing`,
        };
      }
      if (hashes.get(anchor.seq) !== anchor.hash) {
        return {
          ok: false,
          checked: (previous?.lastSeq ?? 0) + chain.checked,
          seq: anchor.seq,
          reason: `the entry differs from its anchor of ${formatTime(anchor.anchoredAt)}: the log was rewritten`,
        };
      }
    }
    return {
      ok: true,
      checked: (previous?.lastSeq ?? 0) + chain.checked,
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
    const check = () => this.refresh().catch(this.#options.onError);
    this.#verificationTimer = setInterval(check, 30_000);
    void run().then(check);
  }

  /** Stops the schedule and anchors one last time, so a clean shutdown leaves nothing unanchored. */
  async stopAnchoring(): Promise<void> {
    if (!this.#timer) return;
    clearInterval(this.#timer);
    clearInterval(this.#verificationTimer);
    await this.#running?.catch(this.#options.onError);
    this.#timer = undefined;
    await this.anchorNow().catch(this.#options.onError);
  }
}
