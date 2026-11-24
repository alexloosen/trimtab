import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { AuditAnchor } from '@trimtab/core';

/**
 * Where anchors are kept: anywhere but the audit log's own database, so that whoever can change
 * the database can't also change the anchors (ADR 0008). A strategy, so a file can later be
 * replaced by object storage, email or a timestamping service.
 */
export interface AnchorSink {
  /** Human-readable location, for logs and the console. */
  readonly location: string;
  append(anchor: AuditAnchor): Promise<void>;
  /** All anchors, oldest first. */
  readAll(): Promise<AuditAnchor[]>;
}

function isAnchor(value: unknown): value is AuditAnchor {
  const candidate = value as Partial<AuditAnchor> | null;
  return (
    typeof candidate === 'object' &&
    candidate !== null &&
    Number.isInteger(candidate.seq) &&
    typeof candidate.hash === 'string' &&
    /^[0-9a-f]{64}$/.test(candidate.hash) &&
    typeof candidate.anchoredAt === 'string'
  );
}

/** One JSON line per anchor, appended. Point it at a different disk or share than the database. */
export class FileAnchorSink implements AnchorSink {
  readonly location: string;

  constructor(path: string) {
    this.location = path;
  }

  async append(anchor: AuditAnchor): Promise<void> {
    await mkdir(dirname(this.location), { recursive: true });
    await appendFile(this.location, `${JSON.stringify(anchor)}\n`, 'utf8');
  }

  async readAll(): Promise<AuditAnchor[]> {
    let text: string;
    try {
      text = await readFile(this.location, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw error;
    }
    return text
      .split('\n')
      .map((line, index) => ({ line: line.trim(), number: index + 1 }))
      .filter(({ line }) => line !== '')
      .map(({ line, number }) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          parsed = null;
        }
        // A damaged anchor file is itself evidence of tampering; never skip lines silently.
        if (!isAnchor(parsed)) throw new Error(`Anchor file ${this.location}, line ${number}: not a valid anchor`);
        return parsed;
      });
  }
}

/** Keeps anchors in memory: for tests, and for running without anchoring (nothing survives a restart). */
export class MemoryAnchorSink implements AnchorSink {
  readonly location = 'memory';
  readonly #anchors: AuditAnchor[] = [];

  async append(anchor: AuditAnchor): Promise<void> {
    this.#anchors.push(anchor);
  }

  async readAll(): Promise<AuditAnchor[]> {
    return [...this.#anchors];
  }
}
