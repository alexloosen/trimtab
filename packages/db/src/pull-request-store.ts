import { createHash, randomUUID } from 'node:crypto';
import { NotFoundError, type Actor, type PullRequest, type PullRequestEvent, type PullRequestEventKind, type PullRequestState, type PullRequestWithEvents } from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool } from './pool.ts';

interface PullRequestRow {
  id: string;
  case_id: string;
  repo: string;
  number: number;
  url: string;
  head: string;
  base: string;
  state: PullRequestState;
  opened_by_action_id: string;
  created_at: Date;
  updated_at: Date;
}

interface PullRequestEventRow {
  id: string;
  pull_request_id: string;
  kind: PullRequestEventKind;
  author: string;
  body: string;
  url: string | null;
  occurred_at: Date;
  from_trimtab: boolean;
}

function toPullRequest(row: PullRequestRow): PullRequest {
  return {
    id: row.id,
    caseId: row.case_id,
    repo: row.repo,
    number: row.number,
    url: row.url,
    head: row.head,
    base: row.base,
    state: row.state,
    openedByActionId: row.opened_by_action_id,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toEvent(row: PullRequestEventRow): PullRequestEvent {
  return {
    id: row.id,
    pullRequestId: row.pull_request_id,
    kind: row.kind,
    author: row.author,
    body: row.body,
    url: row.url,
    occurredAt: row.occurred_at.toISOString(),
    fromTrimtab: row.from_trimtab,
  };
}

export interface TrackedPullRequest {
  repo: string;
  number: number;
  url: string;
  head: string;
  base: string;
}

/**
 * Starts tracking a pull request an action opened, audited as `pull_request.tracked`. Idempotent per
 * repository and number: a retried `pr.open` that found its pull request open adds nothing. Returns
 * whether it is tracked from now on, i.e. new to Trimtab.
 */
export async function trackPullRequest(pool: Pool, caseId: string, actionId: string, pull: TrackedPullRequest, by: Actor): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const inserted = await client.query<PullRequestRow>(
      `INSERT INTO pull_requests (id, case_id, repo, number, url, head, base, opened_by_action_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (repo, number) DO NOTHING
       RETURNING *`,
      [randomUUID(), caseId, pull.repo, pull.number, pull.url, pull.head, pull.base, actionId],
    );
    const row = inserted.rows[0];
    if (!row) return false;
    await appendAudit(client, {
      actor: by,
      eventType: 'pull_request.tracked',
      subject: { type: 'pull_request', id: row.id },
      caseId,
      payload: { repo: pull.repo, number: pull.number, url: pull.url, actionId },
    });
    return true;
  });
}

/** Pull requests still open, oldest first: the ones the watcher polls. */
export async function listOpenPullRequests(pool: Pool): Promise<PullRequest[]> {
  const result = await pool.query<PullRequestRow>(`SELECT * FROM pull_requests WHERE state = 'open' ORDER BY created_at, id`);
  return result.rows.map(toPullRequest);
}

/** An event as the watcher sees it on GitHub. */
export interface ObservedPullRequestEvent {
  /** Unique per pull request, e.g. `comment:123`. */
  externalId: string;
  kind: PullRequestEventKind;
  author: string;
  body: string;
  url: string | null;
  occurredAt: Date;
  /** For reviews: approved, changes_requested, commented or dismissed. */
  verdict?: string;
  /** A comment Trimtab posted for an agent's pr.comment. */
  fromTrimtab?: boolean;
  /** For such comments: the pr.comment action, which names the agent. */
  actionId?: string;
}

/**
 * Files new events of a pull request into its case, each audited as `pull_request.<kind>` with a
 * hash of its text (ADR 0013). A `merged` or `closed` event also ends tracking. Events stored before
 * are skipped, so polling twice is harmless. Returns the events that were new.
 */
export async function recordPullRequestEvents(
  pool: Pool,
  pull: PullRequest,
  events: readonly ObservedPullRequestEvent[],
  by: Actor,
): Promise<PullRequestEvent[]> {
  return withTransaction(pool, async (client) => {
    const stored: PullRequestEvent[] = [];
    for (const event of events) {
      const inserted = await client.query<PullRequestEventRow>(
        `INSERT INTO pull_request_events (id, pull_request_id, external_id, kind, author, body, url, occurred_at, from_trimtab)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (pull_request_id, external_id) DO NOTHING
         RETURNING *`,
        [randomUUID(), pull.id, event.externalId, event.kind, event.author, event.body, event.url, event.occurredAt, event.fromTrimtab === true],
      );
      const row = inserted.rows[0];
      if (!row) continue;
      if (event.kind === 'merged' || event.kind === 'closed') {
        await client.query(`UPDATE pull_requests SET state = $2, updated_at = now() WHERE id = $1`, [pull.id, event.kind]);
      }
      await appendAudit(client, {
        actor: by,
        eventType: `pull_request.${event.kind}`,
        subject: { type: 'pull_request', id: pull.id },
        caseId: pull.caseId,
        payload: {
          repo: pull.repo,
          number: pull.number,
          author: event.author,
          url: event.url,
          bodySha256: createHash('sha256').update(event.body, 'utf8').digest('hex'),
          ...(event.verdict ? { verdict: event.verdict } : {}),
          ...(event.fromTrimtab ? { fromTrimtab: true } : {}),
          ...(event.actionId ? { actionId: event.actionId } : {}),
        },
      });
      stored.push(toEvent(row));
    }
    return stored;
  });
}

/** A case's pull requests with their events, oldest first. */
export async function listPullRequestsOfCase(pool: Pool, caseId: string): Promise<PullRequestWithEvents[]> {
  const pulls = await pool.query<PullRequestRow>('SELECT * FROM pull_requests WHERE case_id = $1 ORDER BY created_at, id', [caseId]);
  if (pulls.rowCount === 0) return [];
  const events = await pool.query<PullRequestEventRow>(
    'SELECT * FROM pull_request_events WHERE pull_request_id = ANY($1::uuid[]) ORDER BY occurred_at, created_at, id',
    [pulls.rows.map((row) => row.id)],
  );
  return pulls.rows.map((row) => ({
    ...toPullRequest(row),
    events: events.rows.filter((event) => event.pull_request_id === row.id).map(toEvent),
  }));
}

/** One tracked pull request with its recorded events. Throws NotFoundError if unknown. */
export async function getPullRequest(pool: Pool, id: string): Promise<PullRequestWithEvents> {
  const result = await pool.query<PullRequestRow>('SELECT * FROM pull_requests WHERE id = $1', [id]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Pull request', id);
  const events = await pool.query<PullRequestEventRow>(
    'SELECT * FROM pull_request_events WHERE pull_request_id = $1 ORDER BY occurred_at, created_at, id',
    [row.id],
  );
  return { ...toPullRequest(row), events: events.rows.map(toEvent) };
}
