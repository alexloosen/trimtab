import { createHash, randomUUID } from 'node:crypto';
import { NotFoundError, type Actor, type ActorType, type ContextPack } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool } from './pool.ts';

interface ContextPackRow {
  id: string;
  name: string;
  repo: string | null;
  version: number;
  sha256: string;
  description: string;
  content: string;
  active: boolean;
  created_by_type: ActorType;
  created_by_id: string;
  created_at: Date;
}

function toPack(row: ContextPackRow): ContextPack {
  return {
    id: row.id,
    name: row.name,
    repo: row.repo,
    version: row.version,
    sha256: row.sha256,
    description: row.description,
    content: row.content,
    active: row.active,
    createdBy: { type: row.created_by_type, id: row.created_by_id },
    createdAt: row.created_at.toISOString(),
  };
}

export interface PublishContextPackInput {
  name: string;
  repo?: string | null;
  description?: string;
  content: string;
  by: Actor;
}

/**
 * Publishes a new immutable version of a named context pack, deactivating any prior active version,
 * and records `context_pack.published` with the content SHA-256 in the audit log.
 */
export async function publishContextPack(pool: Pool, input: PublishContextPackInput): Promise<ContextPack> {
  const normalized = input.content.replace(/\r\n/g, '\n').trim();
  const sha256 = createHash('sha256').update(normalized, 'utf8').digest('hex');
  return withTransaction(pool, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext(current_schema() || ':context_pack:' || $1))", [input.name]);
    const prev = await client.query<{ max: number | null }>('SELECT max(version) AS max FROM context_packs WHERE name = $1', [input.name]);
    const nextVersion = Number(prev.rows[0]?.max ?? 0) + 1;

    await client.query('UPDATE context_packs SET active = false WHERE name = $1 AND active = true', [input.name]);
    const inserted = await client.query<ContextPackRow>(
      `INSERT INTO context_packs (id, name, repo, version, sha256, description, content, active, created_by_type, created_by_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, true, $8, $9)
       RETURNING *`,
      [
        randomUUID(),
        input.name,
        input.repo ?? null,
        nextVersion,
        sha256,
        (input.description ?? '').trim(),
        normalized,
        input.by.type,
        input.by.id,
      ],
    );
    const pack = toPack(inserted.rows[0]!);
    await appendAudit(client, {
      actor: input.by,
      eventType: 'context_pack.published',
      subject: { type: 'context_pack', id: pack.id },
      caseId: null,
      payload: {
        name: pack.name,
        repo: pack.repo,
        version: pack.version,
        sha256: pack.sha256,
      },
    });
    return pack;
  });
}

/** Deactivates the active version of a context pack; prior versions remain immutable for audit history. */
export async function archiveContextPack(pool: Pool, name: string, by: Actor): Promise<ContextPack> {
  return withTransaction(pool, async (client) => {
    const updated = await client.query<ContextPackRow>(
      'UPDATE context_packs SET active = false WHERE name = $1 AND active = true RETURNING *',
      [name],
    );
    const row = updated.rows[0];
    if (!row) throw new NotFoundError('Context pack', name);
    const pack = toPack(row);
    await appendAudit(client, {
      actor: by,
      eventType: 'context_pack.archived',
      subject: { type: 'context_pack', id: pack.id },
      caseId: null,
      payload: { name: pack.name, version: pack.version, sha256: pack.sha256 },
    });
    return pack;
  });
}

/** Lists context packs (active only by default, or full version history), ordered by name and newest version first. */
export async function listContextPacks(pool: Pool, options: { activeOnly?: boolean } = {}): Promise<ContextPack[]> {
  const sql = options.activeOnly
    ? 'SELECT * FROM context_packs WHERE active = true ORDER BY name, version DESC'
    : 'SELECT * FROM context_packs ORDER BY name, version DESC';
  const result = await pool.query<ContextPackRow>(sql);
  return result.rows.map(toPack);
}

/** Active context packs applicable to a run (`repo IS NULL` tenant-wide packs plus matching repo packs). */
export async function activeContextPacksForRepo(pool: Pool, repo: string | null): Promise<ContextPack[]> {
  const result = await pool.query<ContextPackRow>(
    `SELECT * FROM context_packs
     WHERE active = true AND (repo IS NULL OR ($1::text IS NOT NULL AND repo = $1))
     ORDER BY (repo IS NOT NULL), name`,
    [repo],
  );
  return result.rows.map(toPack);
}

/** Loads specific immutable `(name, version)` context packs for a run that recorded them at creation time. */
export async function loadContextPackVersions(
  pool: Pool,
  refs: readonly { name: string; version: number }[],
): Promise<ContextPack[]> {
  if (refs.length === 0) return [];
  const names = refs.map((r) => r.name);
  const versions = refs.map((r) => r.version);
  const result = await pool.query<ContextPackRow>(
    `SELECT cp.*
     FROM context_packs cp
     JOIN unnest($1::text[], $2::int[]) WITH ORDINALITY AS wanted(name, version, ord)
       ON cp.name = wanted.name AND cp.version = wanted.version
     ORDER BY wanted.ord`,
    [names, versions],
  );
  return result.rows.map(toPack);
}
