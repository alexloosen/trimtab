import { randomUUID } from 'node:crypto';
import { GithubApiError, type GithubApi, type GithubCheckRun, type GithubCommitStatus, type GithubPullFile } from '@trimtab/connectors';
import {
  ValidationError,
  type Actor,
  type PullRequest,
  type PullRequestCheck,
  type PullRequestChecksOverall,
  type PullRequestEvent,
  type PullRequestFile,
  type PullRequestInspection,
  type PullRequestReviewVerdict,
  type PullRequestWithEvents,
} from '@trimtab/core';
import {
  getCase,
  getPullRequest,
  listOpenPullRequests,
  listPullRequestsOfCase,
  recordPullRequestEvents,
  type ObservedPullRequestEvent,
  type Pool,
} from '@trimtab/db';

/** Who the audit log records for what happens on GitHub. */
export const GITHUB_INGRESS: Actor = { type: 'system', id: 'github' };

const FILE_STATUSES = new Set<PullRequestFile['status']>(['added', 'modified', 'removed', 'renamed', 'copied', 'changed']);

function normalizeFile(file: GithubPullFile): PullRequestFile {
  const status = FILE_STATUSES.has(file.status as PullRequestFile['status']) ? (file.status as PullRequestFile['status']) : 'modified';
  return {
    filename: file.filename,
    status,
    additions: file.additions,
    deletions: file.deletions,
    changes: file.changes,
    patch: file.patch ?? null,
    ...(file.previous_filename ? { previousFilename: file.previous_filename } : {}),
  };
}

function normalizeCheckRun(run: GithubCheckRun): PullRequestCheck {
  const status = run.status === 'queued' || run.status === 'in_progress' || run.status === 'completed' ? run.status : 'completed';
  const validConclusions = new Set(['success', 'failure', 'neutral', 'cancelled', 'skipped', 'timed_out', 'action_required']);
  const conclusion =
    status !== 'completed'
      ? 'pending'
      : run.conclusion && validConclusions.has(run.conclusion)
        ? (run.conclusion as PullRequestCheck['conclusion'])
        : null;
  return {
    id: `check:${run.id}`,
    name: run.name,
    status,
    conclusion,
    summary: run.output?.title || run.output?.summary || null,
    url: run.html_url,
  };
}

function normalizeCommitStatus(item: GithubCommitStatus): PullRequestCheck {
  const state = item.state.toLowerCase();
  const pending = state === 'pending';
  const conclusion: PullRequestCheck['conclusion'] =
    state === 'success' ? 'success' : state === 'failure' || state === 'error' ? 'failure' : 'pending';
  return {
    id: `status:${item.id}`,
    name: item.context,
    status: pending ? 'in_progress' : 'completed',
    conclusion,
    summary: item.description,
    url: item.target_url,
  };
}

function overallChecks(checks: readonly PullRequestCheck[]): PullRequestChecksOverall {
  if (checks.length === 0) return 'none';
  if (checks.some((c) => c.conclusion === 'failure' || c.conclusion === 'timed_out' || c.conclusion === 'cancelled' || c.conclusion === 'action_required')) {
    return 'failing';
  }
  if (checks.some((c) => c.status !== 'completed' || c.conclusion === 'pending' || c.conclusion === null)) {
    return 'pending';
  }
  return 'passing';
}

const VERDICT_TO_GITHUB: Record<PullRequestReviewVerdict, 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'> = {
  comment: 'COMMENT',
  approve: 'APPROVE',
  changes_requested: 'REQUEST_CHANGES',
};

const VERDICT_LABEL: Record<PullRequestReviewVerdict, string> = {
  comment: 'Commented',
  approve: 'Approved',
  changes_requested: 'Changes requested',
};

export interface SubmitReviewCommand {
  verdict: PullRequestReviewVerdict;
  body: string;
  by: Actor;
}

/** The pull requests of cases and what happened to them (ADR 0013). */
export class PullRequestService {
  readonly #pool: Pool;
  readonly #githubApi: GithubApi | null;

  constructor(pool: Pool, githubApi: GithubApi | null = null) {
    this.#pool = pool;
    this.#githubApi = githubApi;
  }

  /** Throws NotFoundError for an unknown case. */
  async ofCase(caseId: string): Promise<PullRequestWithEvents[]> {
    await getCase(this.#pool, caseId);
    return listPullRequestsOfCase(this.#pool, caseId);
  }

  /** The pull requests still worth watching. */
  open(): Promise<PullRequest[]> {
    return listOpenPullRequests(this.#pool);
  }

  /** Files what the watcher saw; returns only what was new. */
  record(pull: PullRequest, events: readonly ObservedPullRequestEvent[]): Promise<PullRequestEvent[]> {
    return recordPullRequestEvents(this.#pool, pull, events, GITHUB_INGRESS);
  }

  /**
   * Loads live GitHub details (files with unified diffs, commits, CI check runs & commit statuses)
   * alongside Trimtab's recorded events so approvers can review pull requests without leaving the console.
   */
  async inspect(pullRequestId: string): Promise<PullRequestInspection> {
    const pullRequest = await getPullRequest(this.#pool, pullRequestId);
    if (!this.#githubApi) {
      return {
        pullRequest,
        live: false,
        title: null,
        body: null,
        draft: false,
        mergeable: null,
        headSha: null,
        additions: 0,
        deletions: 0,
        changedFiles: 0,
        files: [],
        commits: [],
        checks: [],
        checksOverall: 'none',
        error: null,
      };
    }

    try {
      const [pull, rawFiles, rawCommits] = await Promise.all([
        this.#githubApi.getPull(pullRequest.repo, pullRequest.number),
        this.#githubApi.listPullFiles(pullRequest.repo, pullRequest.number),
        this.#githubApi.listPullCommits(pullRequest.repo, pullRequest.number),
      ]);
      const headSha = pull.head.sha;
      const [checkRuns, combinedStatus] = await Promise.all([
        this.#githubApi.listCheckRuns(pullRequest.repo, headSha).catch(() => []),
        this.#githubApi.getCombinedStatus(pullRequest.repo, headSha).catch(() => ({ state: 'pending', statuses: [] })),
      ]);

      const files = rawFiles.map(normalizeFile);
      const commits = rawCommits.map((item) => ({
        sha: item.sha,
        message: item.commit.message,
        author: item.author?.login ?? item.commit.author?.name ?? 'unknown',
        date: item.commit.author?.date ?? null,
        url: item.html_url ?? null,
      }));
      const checks: PullRequestCheck[] = [
        ...checkRuns.map(normalizeCheckRun),
        ...combinedStatus.statuses.map(normalizeCommitStatus),
      ];
      const additions = pull.additions ?? files.reduce((sum, file) => sum + file.additions, 0);
      const deletions = pull.deletions ?? files.reduce((sum, file) => sum + file.deletions, 0);
      const changedFiles = pull.changed_files ?? files.length;

      return {
        pullRequest,
        live: true,
        title: pull.title ?? null,
        body: pull.body ?? null,
        draft: pull.draft === true,
        mergeable: pull.mergeable ?? null,
        headSha,
        additions,
        deletions,
        changedFiles,
        files,
        commits,
        checks,
        checksOverall: overallChecks(checks),
        error: null,
      };
    } catch (error) {
      return {
        pullRequest,
        live: false,
        title: null,
        body: null,
        draft: false,
        mergeable: null,
        headSha: null,
        additions: 0,
        deletions: 0,
        changedFiles: 0,
        files: [],
        commits: [],
        checks: [],
        checksOverall: 'none',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }

  /**
   * Submits a human review or comment on a tracked pull request directly from Trimtab, forwards it
   * to GitHub when connected, and records it in the case + audit log under the human's identity.
   */
  async submitReview(pullRequestId: string, command: SubmitReviewCommand): Promise<PullRequestEvent> {
    const pull = await getPullRequest(this.#pool, pullRequestId);
    const trimmedBody = command.body.trim();
    if (command.verdict !== 'approve' && !trimmedBody) {
      throw new ValidationError('Write a comment explaining your review or requested changes');
    }

    const label = VERDICT_LABEL[command.verdict];
    const displayBody = trimmedBody ? `${label}: ${trimmedBody}` : label;
    const githubBody = trimmedBody || label;
    let externalId = `console-review:${randomUUID()}`;
    let url: string | null = pull.url;

    if (this.#githubApi) {
      try {
        const created = await this.#githubApi.createReview(pull.repo, pull.number, {
          event: VERDICT_TO_GITHUB[command.verdict],
          body: githubBody,
        });
        externalId = `review:${created.id}`;
        url = created.html_url || pull.url;
      } catch (error) {
        // GitHub refuses APPROVE / REQUEST_CHANGES on PRs opened by the same token owner (422).
        // Fall back to a conversation comment so single-token setups still propagate feedback.
        if (error instanceof GithubApiError && error.status === 422 && command.verdict !== 'comment') {
          const comment = await this.#githubApi.createComment(pull.repo, pull.number, `**${label}** (via Trimtab by ${command.by.id}):\n\n${githubBody}`);
          externalId = `comment:${comment.id}`;
          url = comment.html_url || pull.url;
        } else {
          throw error;
        }
      }
    }

    const kind = command.verdict === 'comment' ? 'comment' : 'review';
    const verdict = command.verdict === 'approve' ? 'approved' : command.verdict === 'changes_requested' ? 'changes_requested' : 'commented';
    const [stored] = await recordPullRequestEvents(
      this.#pool,
      pull,
      [
        {
          externalId,
          kind,
          author: command.by.id,
          body: kind === 'review' ? displayBody : trimmedBody,
          url,
          occurredAt: new Date(),
          ...(kind === 'review' ? { verdict } : {}),
        },
      ],
      command.by,
    );
    return stored!;
  }
}
