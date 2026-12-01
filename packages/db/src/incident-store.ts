import { createHash, randomUUID } from 'node:crypto';
import {
  caseReference,
  ConflictError,
  incidentReference,
  NotFoundError,
  type Actor,
  type ActorType,
  type Incident,
  type IncidentDetail,
  type IncidentLink,
  type IncidentNote,
  type IncidentStatus,
  type IncidentSwitch,
  type AuditEntry,
  type Postmortem,
  type PostmortemText,
} from '@trimtab/core';
import { toAuditEntry, type AuditRow } from './audit-store.ts';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';

interface IncidentRow {
  id: string;
  number: string;
  title: string;
  summary: string;
  status: IncidentStatus;
  trigger_kind: 'person' | 'breaker' | 'budget';
  trigger_rule: string | null;
  agent_id: string | null;
  switch_kind: IncidentSwitch['kind'] | null;
  opened_by_type: ActorType;
  opened_by_id: string;
  created_at: Date;
  contained_at: Date | null;
  resolved_at: Date | null;
  resolved_by_type: ActorType | null;
  resolved_by_id: string | null;
  resolution: string | null;
}

function switchOf(row: IncidentRow): IncidentSwitch | null {
  if (row.switch_kind === 'agent' && row.agent_id) return { kind: 'agent', agentId: row.agent_id };
  if (row.switch_kind === 'pipeline' || row.switch_kind === 'halt') return { kind: row.switch_kind };
  return null;
}

function toIncident(row: IncidentRow): Incident {
  return {
    id: row.id,
    number: Number(row.number),
    title: row.title,
    summary: row.summary,
    status: row.status,
    trigger: row.trigger_kind === 'person' ? { kind: 'person' } : { kind: row.trigger_kind, rule: row.trigger_rule ?? '' },
    agentId: row.agent_id,
    switch: switchOf(row),
    openedBy: { type: row.opened_by_type, id: row.opened_by_id },
    createdAt: row.created_at.toISOString(),
    containedAt: row.contained_at?.toISOString() ?? null,
    resolved:
      row.resolved_at && row.resolved_by_type && row.resolved_by_id
        ? { by: { type: row.resolved_by_type, id: row.resolved_by_id }, at: row.resolved_at.toISOString(), resolution: row.resolution ?? '' }
        : null,
  };
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

export interface OpenIncidentInput {
  title: string;
  summary: string;
  trigger: Incident['trigger'];
  agentId: string | null;
  /** The switch already flipped for this incident, if any. */
  switch: IncidentSwitch | null;
  links: { type: IncidentLink['type']; id: string }[];
  by: Actor;
  /** For breaker trips: the policy version whose rule tripped. */
  policyVersion?: string | null;
}

const LINK_TABLES: Record<IncidentLink['type'], string> = { case: 'cases', action: 'actions', run: 'agent_runs' };

async function lockIncident(client: PoolClient, id: string): Promise<IncidentRow> {
  const result = await client.query<IncidentRow>('SELECT * FROM incidents WHERE id = $1 FOR UPDATE', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Incident', id);
  return row;
}

/** Opens an incident with what it is about, audited as `incident.opened`. Unknown cases, actions or runs are refused. */
export async function openIncident(pool: Pool, input: OpenIncidentInput): Promise<Incident> {
  return withTransaction(pool, async (client) => {
    if (input.agentId) {
      const agent = await client.query('SELECT 1 FROM agents WHERE id = $1', [input.agentId]);
      if (agent.rowCount === 0) throw new NotFoundError('Agent', input.agentId);
    }
    for (const link of input.links) {
      // The table name comes from a fixed map, never from input.
      const found = await client.query(`SELECT 1 FROM ${LINK_TABLES[link.type]} WHERE id = $1`, [link.id]);
      if (found.rowCount === 0) throw new NotFoundError(link.type === 'run' ? 'Run' : link.type === 'case' ? 'Case' : 'Action', link.id);
    }
    const inserted = await client.query<IncidentRow>(
      `INSERT INTO incidents (id, title, summary, trigger_kind, trigger_rule, agent_id, switch_kind, opened_by_type, opened_by_id, status, contained_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, CASE WHEN $10 = 'contained' THEN now() END)
       RETURNING *`,
      [
        randomUUID(),
        input.title,
        input.summary,
        input.trigger.kind,
        input.trigger.kind === 'person' ? null : input.trigger.rule,
        input.agentId,
        input.switch?.kind ?? null,
        input.by.type,
        input.by.id,
        // A flipped switch has stopped the damage already.
        input.switch ? 'contained' : 'open',
      ],
    );
    // The insert returns its row.
    const incident = toIncident(inserted.rows[0]!);
    for (const link of input.links) {
      await client.query('INSERT INTO incident_links (incident_id, subject_type, subject_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING', [
        incident.id,
        link.type,
        link.id,
      ]);
    }
    await appendAudit(client, {
      actor: input.by,
      eventType: 'incident.opened',
      subject: { type: 'incident', id: incident.id },
      policyVersion: input.policyVersion ?? null,
      payload: {
        reference: incidentReference(incident.number),
        title: incident.title,
        trigger: incident.trigger,
        agentId: incident.agentId,
        switch: incident.switch,
        links: input.links,
      },
    });
    return incident;
  });
}

/** Newest first; unresolved ones only if asked. */
export async function listIncidents(pool: Pool, query: { unresolved?: boolean } = {}): Promise<Incident[]> {
  const result = await pool.query<IncidentRow>(
    `SELECT * FROM incidents WHERE ($1::boolean IS NOT TRUE OR status IN ('open', 'contained')) ORDER BY created_at DESC, number DESC LIMIT 200`,
    [query.unresolved ?? false],
  );
  return result.rows.map(toIncident);
}

/** An incident with what it is about and its notes. */
export async function getIncident(pool: Pool, id: string): Promise<IncidentDetail> {
  const result = await pool.query<IncidentRow>('SELECT * FROM incidents WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Incident', id);
  const links = await pool.query<{ type: IncidentLink['type']; id: string; case_id: string; number: string; title: string; detail: string | null }>(
    `SELECT l.subject_type AS type, l.subject_id AS id, c.id AS case_id, c.number, c.title,
            CASE l.subject_type
              WHEN 'action' THEN a.type || ' by ' || a.agent_id || ' (' || a.status || ')'
              WHEN 'run' THEN r.agent_id || ' run (' || r.status || ')'
            END AS detail
     FROM incident_links l
     LEFT JOIN actions a ON l.subject_type = 'action' AND a.id = l.subject_id
     LEFT JOIN agent_runs r ON l.subject_type = 'run' AND r.id = l.subject_id
     JOIN cases c ON c.id = CASE l.subject_type WHEN 'case' THEN l.subject_id WHEN 'action' THEN a.case_id ELSE r.case_id END
     WHERE l.incident_id = $1
     ORDER BY l.subject_type, c.number`,
    [id],
  );
  const notes = await pool.query<{ id: string; author_type: ActorType; author_id: string; text: string; created_at: Date }>(
    'SELECT * FROM incident_notes WHERE incident_id = $1 ORDER BY created_at, id',
    [id],
  );
  const postmortem = await pool.query<PostmortemRow>('SELECT * FROM incident_postmortems WHERE incident_id = $1', [id]);
  return {
    ...toIncident(row),
    links: links.rows.map((link) => ({
      type: link.type,
      id: link.id,
      caseId: link.case_id,
      label: `${caseReference(Number(link.number))}${link.detail ? `: ${link.detail}` : `: ${link.title}`}`,
    })),
    notes: notes.rows.map((note): IncidentNote => ({
      id: note.id,
      author: { type: note.author_type, id: note.author_id },
      text: note.text,
      createdAt: note.created_at.toISOString(),
    })),
    postmortem: postmortem.rows[0] ? toPostmortem(postmortem.rows[0]) : null,
  };
}

interface PostmortemRow {
  summary: string;
  impact: string;
  timeline: string;
  cause: string;
  helped: string;
  hurt: string;
  follow_ups: string;
  written_by_type: ActorType;
  written_by_id: string;
  written_at: Date;
}

function toPostmortem(row: PostmortemRow): Postmortem {
  return {
    summary: row.summary,
    impact: row.impact,
    timeline: row.timeline,
    cause: row.cause,
    helped: row.helped,
    hurt: row.hurt,
    followUps: row.follow_ups,
    writtenBy: { type: row.written_by_type, id: row.written_by_id },
    writtenAt: row.written_at.toISOString(),
  };
}

/**
 * Records the postmortem of a resolved incident, which makes it reviewed: audited as
 * `incident.reviewed` with a hash of the text, which stays here. Written once.
 */
export async function writePostmortem(pool: Pool, id: string, text: PostmortemText, by: Actor): Promise<void> {
  await withTransaction(pool, async (client) => {
    const row = await lockIncident(client, id);
    const reference = incidentReference(Number(row.number));
    if (row.status === 'reviewed') throw new ConflictError(`${reference} has its postmortem already`);
    if (row.status !== 'resolved') throw new ConflictError(`${reference} is ${row.status}; resolve it before writing its postmortem`);
    await client.query(
      `INSERT INTO incident_postmortems (incident_id, summary, impact, timeline, cause, helped, hurt, follow_ups, written_by_type, written_by_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [id, text.summary, text.impact, text.timeline, text.cause, text.helped, text.hurt, text.followUps, by.type, by.id],
    );
    await client.query(`UPDATE incidents SET status = 'reviewed', updated_at = now() WHERE id = $1`, [id]);
    await appendAudit(client, {
      actor: by,
      eventType: 'incident.reviewed',
      subject: { type: 'incident', id },
      payload: { postmortemSha256: sha256(JSON.stringify(text)) },
    });
  });
}

/** Adds what an incident is about after it was opened, e.g. a policy change it led to; audited as `incident.linked`. */
export async function linkToIncident(pool: Pool, id: string, link: { type: IncidentLink['type']; id: string }, by: Actor): Promise<void> {
  await withTransaction(pool, async (client) => {
    await lockIncident(client, id);
    const inserted = await client.query(
      'INSERT INTO incident_links (incident_id, subject_type, subject_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
      [id, link.type, link.id],
    );
    if (inserted.rowCount === 0) return;
    await client.query('UPDATE incidents SET updated_at = now() WHERE id = $1', [id]);
    await appendAudit(client, { actor: by, eventType: 'incident.linked', subject: { type: 'incident', id }, payload: { type: link.type, id: link.id } });
  });
}

/**
 * The audit log as it concerns an incident, oldest first: entries about the incident itself, its
 * actions and runs, and everything on its cases. At most `limit` entries.
 */
export async function incidentAuditTrail(pool: Pool, id: string, limit = 200): Promise<AuditEntry[]> {
  const result = await pool.query<AuditRow>(
    `SELECT e.* FROM audit_entries e
     WHERE (e.subject_type = 'incident' AND e.subject_id = $1::uuid::text)
        OR EXISTS (SELECT 1 FROM incident_links l
                   WHERE l.incident_id = $1::uuid
                     AND ((l.subject_type = 'case' AND e.case_id = l.subject_id)
                       OR (l.subject_type IN ('action', 'run') AND e.subject_type = l.subject_type AND e.subject_id = l.subject_id::text)))
     ORDER BY e.seq
     LIMIT $2`,
    [id, limit],
  );
  return result.rows.map(toAuditEntry);
}

/** Adds a note, audited as `incident.noted` with a hash of its text. */
export async function addIncidentNote(pool: Pool, id: string, text: string, by: Actor): Promise<void> {
  await withTransaction(pool, async (client) => {
    await lockIncident(client, id);
    await client.query('INSERT INTO incident_notes (id, incident_id, author_type, author_id, text) VALUES ($1, $2, $3, $4, $5)', [
      randomUUID(),
      id,
      by.type,
      by.id,
      text,
    ]);
    await client.query('UPDATE incidents SET updated_at = now() WHERE id = $1', [id]);
    await appendAudit(client, {
      actor: by,
      eventType: 'incident.noted',
      subject: { type: 'incident', id },
      payload: { noteSha256: sha256(text) },
    });
  });
}

/** The damage is stopped: open → contained, audited as `incident.contained`. */
export async function containIncident(pool: Pool, id: string, by: Actor): Promise<void> {
  await withTransaction(pool, async (client) => {
    const row = await lockIncident(client, id);
    if (row.status !== 'open') throw new ConflictError(`${incidentReference(Number(row.number))} is ${row.status}, not open`);
    await client.query(`UPDATE incidents SET status = 'contained', contained_at = now(), updated_at = now() WHERE id = $1`, [id]);
    await appendAudit(client, { actor: by, eventType: 'incident.contained', subject: { type: 'incident', id }, payload: {} });
  });
}

/** Resolves an open or contained incident with a resolution, audited as `incident.resolved` with its hash. */
export async function resolveIncident(pool: Pool, id: string, resolution: string, by: Actor): Promise<Incident> {
  return withTransaction(pool, async (client) => {
    const row = await lockIncident(client, id);
    if (row.status === 'resolved' || row.status === 'reviewed') {
      throw new ConflictError(`${incidentReference(Number(row.number))} is ${row.status} already`);
    }
    const updated = await client.query<IncidentRow>(
      `UPDATE incidents SET status = 'resolved', resolved_at = now(), resolved_by_type = $2, resolved_by_id = $3, resolution = $4, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [id, by.type, by.id, resolution],
    );
    await appendAudit(client, {
      actor: by,
      eventType: 'incident.resolved',
      subject: { type: 'incident', id },
      payload: { resolutionSha256: sha256(resolution) },
    });
    return toIncident(updated.rows[0]!);
  });
}
