import { ACTION_MARKER, GithubApi, type GithubPull, type GithubReview } from '@trimtab/connectors';
import type { PullRequest } from '@trimtab/core';
import type { ObservedPullRequestEvent } from '@trimtab/db';
import type { PullRequestService } from '../services/pull-request-service.ts';

export interface PullRequestWatcherOptions {
  pollMs: number;
  onError: (error: unknown) => void;
}

const VERDICTS: Record<string, string> = {
  APPROVED: 'Approved',
  CHANGES_REQUESTED: 'Changes requested',
  COMMENTED: 'Commented',
  DISMISSED: 'Dismissed',
};

function reviewEvent(review: GithubReview): ObservedPullRequestEvent | null {
  const verdict = VERDICTS[review.state];
  // Pending reviews are drafts nobody else sees yet.
  if (!verdict || !review.submitted_at) return null;
  return {
    externalId: `review:${review.id}`,
    kind: 'review',
    verdict: review.state.toLowerCase(),
    headSha: review.commit_id ?? null,
    author: review.user?.login ?? 'unknown',
    body: review.body ? `${verdict}: ${review.body}` : verdict,
    url: review.html_url,
    occurredAt: new Date(review.submitted_at),
  };
}

function stateEvent(pull: GithubPull): ObservedPullRequestEvent | null {
  if (pull.merged && pull.merged_at) {
    return { externalId: 'merged', kind: 'merged', author: pull.merged_by?.login ?? 'unknown', body: '', url: pull.html_url, occurredAt: new Date(pull.merged_at) };
  }
  if (pull.state === 'closed') {
    // The pulls API doesn't say who closed it.
    return { externalId: 'closed', kind: 'closed', author: 'unknown', body: '', url: pull.html_url, occurredAt: new Date(pull.closed_at ?? Date.now()) };
  }
  return null;
}

/**
 * Ingress for pull requests (ADR 0013): polls every open pull request a case opened, and files new
 * comments, reviews and the merge or close into the case. Comments Trimtab posted (they carry the
 * action marker) are filed too, marked `fromTrimtab`: other agents read them, e.g. the reviewer's review.
 */
export class PullRequestWatcher {
  readonly #api: GithubApi;
  readonly #pullRequests: PullRequestService;
  readonly #options: PullRequestWatcherOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #polling: Promise<number> | undefined;

  constructor(api: GithubApi, pullRequests: PullRequestService, options: PullRequestWatcherOptions) {
    this.#api = api;
    this.#pullRequests = pullRequests;
    this.#options = options;
  }

  /** Checks every open pull request once. Returns how many events were new. */
  async pollOnce(): Promise<number> {
    let recorded = 0;
    for (const pull of await this.#pullRequests.open()) {
      // One failing repository (e.g. a revoked token) shouldn't stop the others.
      try {
        const { headSha, events } = await this.#observe(pull);
        if (headSha && pull.headSha !== headSha) {
          await this.#pullRequests.syncHead(pull.id, headSha);
        }
        recorded += (await this.#pullRequests.record(pull, events)).length;
      } catch (error) {
        this.#options.onError(error);
      }
    }
    return recorded;
  }

  async #observe(pull: PullRequest): Promise<{ headSha: string | null; events: ObservedPullRequestEvent[] }> {
    const [state, comments, lineComments, reviews] = await Promise.all([
      this.#api.getPull(pull.repo, pull.number),
      this.#api.listComments(pull.repo, pull.number),
      this.#api.listReviewComments(pull.repo, pull.number),
      this.#api.listReviews(pull.repo, pull.number),
    ]);
    const conversation: ObservedPullRequestEvent[] = [
      ...comments.map((comment) => ({
        externalId: `comment:${comment.id}`,
        kind: 'comment' as const,
        author: comment.user?.login ?? 'unknown',
        body: comment.body.replace(ACTION_MARKER, '').trim(),
        url: comment.html_url,
        occurredAt: new Date(comment.created_at),
        fromTrimtab: ACTION_MARKER.test(comment.body),
        actionId: ACTION_MARKER.exec(comment.body)?.[1],
      })),
      ...lineComments.map((comment) => ({
        externalId: `review-comment:${comment.id}`,
        kind: 'comment' as const,
        author: comment.user?.login ?? 'unknown',
        body: `${comment.path}${comment.line ? `:${comment.line}` : ''}: ${comment.body}`,
        url: comment.html_url,
        occurredAt: new Date(comment.created_at),
      })),
      ...reviews.map(reviewEvent).filter((event) => event !== null),
    ].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
    const end = stateEvent(state);
    // The merge or close comes last: it ends tracking.
    return { headSha: state.head?.sha ?? null, events: end ? [...conversation, end] : conversation };
  }

  /** Polls now and then every `pollMs`; a poll never overlaps the previous one. */
  start(): void {
    if (this.#timer) return;
    const run = () => {
      if (this.#polling) return;
      this.#polling = this.pollOnce()
        .catch((error: unknown) => {
          this.#options.onError(error);
          return 0;
        })
        .finally(() => {
          this.#polling = undefined;
        });
    };
    this.#timer = setInterval(run, this.#options.pollMs);
    run();
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#polling;
  }
}
