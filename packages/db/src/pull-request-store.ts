import { createHash, randomUUID } from 'node:crypto';
import {
  NotFoundError,
  redactSensitiveText,
  type Actor,
  type PullRequest,
  type PullRequestEvent,
  type PullRequestEventKind,
  type PullRequestReviewStatus,
  type PullRequestState,
  type PullRequestWithEvents,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { enqueueMail } from './followup-store.ts';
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
  head_sha: string | null;
  review_status: PullRequestReviewStatus;
  reviewed_head_sha: string | null;
  reviewed_by: string | null;
  reviewed_at: Date | null;
  review_summary: string | null;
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
  verdict: string | null;
  head_sha: string | null;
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
    headSha: row.head_sha,
    reviewStatus: row.review_status,
    reviewedHeadSha: row.reviewed_head_sha,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    reviewSummary: row.review_summary,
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
    ...(row.verdict ? { verdict: row.verdict } : {}),
    ...(row.head_sha ? { headSha: row.head_sha } : {}),
  };
}

export interface TrackedPullRequest {
  repo: string;
  number: number;
  url: string;
  head: string;
  base: string;
  headSha?: string | null;
}

/**
 * Starts tracking a pull request an action opened, audited as `pull_request.tracked`. Idempotent per
 * repository and number: a retried `pr.open` that found its pull request open adds nothing. Returns
 * whether it is tracked from now on, i.e. new to Trimtab.
 */
export async function trackPullRequest(
  pool: Pool, caseId: string, actionId: string, pull: TrackedPullRequest, by: Actor,
  notice?: { revision: number; draft?: boolean },
): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const inserted = await client.query<PullRequestRow>(
      `INSERT INTO pull_requests (id, case_id, repo, number, url, head, base, head_sha, opened_by_action_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       ON CONFLICT (repo, number) DO NOTHING
       RETURNING *`,
      [randomUUID(), caseId, pull.repo, pull.number, pull.url, pull.head, pull.base, pull.headSha ?? null, actionId],
    );
    const row = inserted.rows[0];
    if (!row) return false;
    await appendAudit(client, {
      actor: by,
      eventType: 'pull_request.tracked',
      subject: { type: 'pull_request', id: row.id },
      caseId,
      payload: { repo: pull.repo, number: pull.number, base: pull.base, url: pull.url, actionId, ...(pull.headSha ? { headSha: pull.headSha } : {}) },
    });
    if (notice) await enqueueMail(client, { id: actionId, caseId, revision: notice.revision }, 'pull_request_mail', notice.draft);
    return true;
  });
}

/** A connector may have recorded the provider response before its execution commit failed. */
export async function pullRequestForAction(pool: Pool, actionId: string): Promise<PullRequest | null> {
  const result = await pool.query<PullRequestRow>('SELECT * FROM pull_requests WHERE opened_by_action_id=$1', [actionId]);
  return result.rows.length === 1 && result.rows[0] ? toPullRequest(result.rows[0]) : null;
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
  /** Head commit SHA when the event occurred, if known. */
  headSha?: string | null;
  /** A comment Trimtab posted for an agent's pr.comment or pr.review. */
  fromTrimtab?: boolean;
  /** For such comments: the pr.comment / pr.review action, which names the agent. */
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
        `INSERT INTO pull_request_events (id, pull_request_id, external_id, kind, author, body, url, occurred_at, from_trimtab, verdict, head_sha)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
         ON CONFLICT (pull_request_id, external_id) DO NOTHING
         RETURNING *`,
        [
          randomUUID(),
          pull.id,
          event.externalId,
          event.kind,
          event.author,
          redactSensitiveText(event.body),
          event.url && redactSensitiveText(event.url),
          event.occurredAt,
          event.fromTrimtab === true,
          event.verdict ?? null,
          event.headSha ?? null,
        ],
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
          base: pull.base,
          author: event.author,
          url: event.url,
          bodySha256: createHash('sha256').update(row.body, 'utf8').digest('hex'),
          ...(event.verdict ? { verdict: event.verdict } : {}),
          ...(event.headSha ? { headSha: event.headSha } : {}),
          ...(event.fromTrimtab ? { fromTrimtab: true } : {}),
          ...(event.actionId ? { actionId: event.actionId } : {}),
        },
      });
      stored.push(toEvent(row));
    }
    return stored;
  });
}

export interface RecordedAutomatedReviewInput {
  repo: string;
  number: number;
  verdict: 'approved' | 'changes_requested';
  headSha: string | null;
  summary: string;
  body: string;
  url: string | null;
  externalId: string;
  actionId: string;
  agentId: string;
}

/**
 * Records a structured automated review verdict (from `pr.review`) against the tracked PR's head SHA,
 * stores the review event, updates `review_status` / `reviewed_head_sha`, and appends `pull_request.review`
 * in one transaction. Idempotent by `(pull_request_id, external_id)`.
 */
export async function recordAutomatedPullRequestReview(
  pool: Pool,
  review: RecordedAutomatedReviewInput,
  by: Actor,
): Promise<PullRequest | null> {
  return withTransaction(pool, async (client) => {
    const found = await client.query<PullRequestRow>('SELECT * FROM pull_requests WHERE repo = $1 AND number = $2 FOR UPDATE', [
      review.repo,
      review.number,
    ]);
    const pull = found.rows[0];
    if (!pull) return null;

    const effectiveSha = review.headSha;
    const inserted = await client.query<PullRequestEventRow>(
      `INSERT INTO pull_request_events (id, pull_request_id, external_id, kind, author, body, url, occurred_at, from_trimtab, verdict, head_sha)
       VALUES ($1, $2, $3, 'review', $4, $5, $6, now(), true, $7, $8)
       ON CONFLICT (pull_request_id, external_id) DO NOTHING
       RETURNING *`,
      [randomUUID(), pull.id, review.externalId, review.agentId, review.body, review.url, review.verdict, effectiveSha],
    );

    // A delayed or retried verdict is history, never an observation of the current branch.
    if (!inserted.rows[0]) return null;
    const updated = await client.query<PullRequestRow>(
      `UPDATE pull_requests
       SET review_status = $3,
           reviewed_head_sha = $2,
           reviewed_by = $4,
           reviewed_at = now(),
           review_summary = $5,
           updated_at = now()
       WHERE id = $1 AND state = 'open' AND head_sha = $2
       RETURNING *`,
      [pull.id, effectiveSha, review.verdict, review.agentId, review.summary],
    );

    await appendAudit(client, {
      actor: by,
      eventType: 'pull_request.review',
      subject: { type: 'pull_request', id: pull.id },
      caseId: pull.case_id,
      payload: {
        repo: pull.repo,
        number: pull.number,
        base: pull.base,
        author: review.agentId,
        url: review.url,
        verdict: review.verdict,
        ...(effectiveSha ? { headSha: effectiveSha } : {}),
        fromTrimtab: true,
        actionId: review.actionId,
        bodySha256: createHash('sha256').update(review.body, 'utf8').digest('hex'),
      },
    });
    return updated.rows[0] ? toPullRequest(updated.rows[0]) : null;
  });
}

/**
 * Syncs a tracked open PR's latest `head_sha` (from `git.push` or GitHub polling). If the head SHA
 * moved forward after an earlier review, resets `review_status` to `pending_review` and appends
 * `pull_request.updated` so the pipeline re-runs automated review on the new commit.
 */
export async function syncPullRequestHead(pool: Pool, pullId: string, headSha: string, by: Actor): Promise<boolean> {
  return withTransaction(pool, async (client) => {
    const found = await client.query<PullRequestRow>('SELECT * FROM pull_requests WHERE id = $1 FOR UPDATE', [pullId]);
    const pull = found.rows[0];
    if (!pull || pull.state !== 'open') return false;
    if (pull.head_sha === headSha) return false;
    const hadPreviousHead = pull.head_sha !== null;
    const needsReview = pull.reviewed_head_sha !== headSha;
    await client.query(
      `UPDATE pull_requests
       SET head_sha = $2,
           review_status = CASE WHEN $3 THEN 'pending_review' ELSE review_status END,
           updated_at = now()
       WHERE id = $1`,
      [pull.id, headSha, needsReview],
    );
    // Only emit `pull_request.updated` when a tracked PR actually moved to a new commit (not when backfilling initial null head_sha).
    if (hadPreviousHead) {
      await appendAudit(client, {
        actor: by,
        eventType: 'pull_request.updated',
        subject: { type: 'pull_request', id: pull.id },
        caseId: pull.case_id,
        payload: { repo: pull.repo, number: pull.number, base: pull.base, previousHeadSha: pull.head_sha, headSha },
      });
    }
    return hadPreviousHead;
  });
}

/** Updates any open tracked PR on `(caseId, repo, head = branch)` when `git.push` pushes a new commit. */
export async function syncOpenPullRequestsForPush(
  pool: Pool,
  caseId: string,
  repo: string,
  branch: string,
  headSha: string,
  by: Actor,
): Promise<number> {
  const open = await pool.query<{ id: string }>(
    `SELECT id FROM pull_requests WHERE case_id = $1 AND repo = $2 AND head = $3 AND state = 'open'`,
    [caseId, repo, branch],
  );
  let updated = 0;
  for (const row of open.rows) {
    if (await syncPullRequestHead(pool, row.id, headSha, by)) updated += 1;
  }
  return updated;
}

/** Finds a tracked pull request by `(repo, number)`, or null if untracked. */
export async function findPullRequestByNumber(pool: Pool, repo: string, number: number): Promise<PullRequest | null> {
  const result = await pool.query<PullRequestRow>('SELECT * FROM pull_requests WHERE repo = $1 AND number = $2', [repo, number]);
  return result.rows[0] ? toPullRequest(result.rows[0]) : null;
}

/** Select just the current PR identity, even when the case has a long conversation. */
export async function openPullsForWorkspace(pool: Pool, caseId: string, repo: string): Promise<PullRequest[]> {
  const result = await pool.query<PullRequestRow>(
    "SELECT * FROM pull_requests WHERE case_id=$1 AND repo=$2 AND state='open'", [caseId, repo],
  );
  return result.rows.map(toPullRequest);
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
