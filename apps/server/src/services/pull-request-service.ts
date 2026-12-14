import { randomUUID } from 'node:crypto';
import { matchesPath } from '@trimtab/policy';
import { mergeBlocker, type MergeProtection } from './merge-protection.ts';
import { requireSafeFields } from './data-boundary.ts';
import { GithubApiError, type GithubApi, type GithubCheckRun, type GithubCommitStatus, type GithubPullFile } from '@trimtab/connectors';
import {
  ConflictError,
  ValidationError,
  type Action,
  type Actor,
  type PullRequest,
  type PullRequestCheck,
  type PullRequestChecksOverall,
  type PullRequestEvent,
  type PullRequestFile,
  type PullRequestInspection,
  type PullRequestReviewGate,
  type PullRequestReviewVerdict,
  type PullRequestWithEvents,
} from '@trimtab/core';
import {
  findPullRequestByNumber,
  getCase,
  getPullRequest,
  latestApprovedPlan,
  listOpenPullRequests,
  listPullRequestsOfCase,
  recordPullRequestEvents,
  syncPullRequestHead,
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
  headSha?: string;
  verdict: PullRequestReviewVerdict;
  body: string;
  by: Actor;
}

export interface ReviewGatePolicy {
  protectedMerges?: ReadonlyMap<string, MergeProtection>;
  /** Whether this tenant requires automated review before human PR approval / pr.merge. */
  automatedReviewEnabled: () => boolean;
  /** Whether a `reviewer` agent run is currently queued or running on the case. */
  hasActiveReviewer: (caseId: string) => Promise<boolean>;
}

const NO_REVIEW_GATE: ReviewGatePolicy = {
  automatedReviewEnabled: () => false,
  hasActiveReviewer: async () => false,
};

/** The pull requests of cases and what happened to them (ADR 0013). */
export class PullRequestService {
  readonly #pool: Pool;
  readonly #githubApi: GithubApi | null;
  readonly #reviewGate: ReviewGatePolicy;

  constructor(pool: Pool, githubApi: GithubApi | null = null, reviewGate: ReviewGatePolicy = NO_REVIEW_GATE) {
    this.#pool = pool;
    this.#githubApi = githubApi;
    this.#reviewGate = reviewGate;
  }

  /** Computes whether human PR approval and `pr.merge` are currently gated by automated review. */
  async reviewGateFor(pull: PullRequest): Promise<PullRequestReviewGate> {
    const reviewerActive = pull.state === 'open' ? await this.#reviewGate.hasActiveReviewer(pull.caseId) : false;
    const required = this.#reviewGate.automatedReviewEnabled() || reviewerActive;
    if (!required || pull.state !== 'open') {
      return { required, blocked: false, reviewerActive, reason: null };
    }
    if (reviewerActive) {
      return {
        required: true,
        blocked: true,
        reviewerActive: true,
        reason: 'Automated review is currently running for this pull request. Wait for the reviewer to finish before approving or merging.',
      };
    }
    const staleHead = pull.headSha !== null && pull.reviewedHeadSha !== pull.headSha;
    if (pull.reviewStatus === 'pending_review' || staleHead) {
      return {
        required: true,
        blocked: true,
        reviewerActive: false,
        reason: 'Waiting for automated review of the latest commit before human approval or merge.',
      };
    }
    if (pull.reviewStatus === 'changes_requested') {
      return {
        required: true,
        blocked: false,
        reviewerActive: false,
        reason: 'Automated review requested changes on the latest commit.',
      };
    }
    return { required: true, blocked: false, reviewerActive: false, reason: null };
  }

  /** All decision channels and the executor use the same pinned revision. */
  async assertMergeAllowed(action: Pick<Action, 'caseId' | 'target'>): Promise<void> {
    const { repo, pr, base, headSha } = action.target;
    const stale = 'Merge target changed or is unverified. Request a fresh review of the current base and commit.';
    if (typeof repo !== 'string' || typeof pr !== 'number' || typeof base !== 'string' || typeof headSha !== 'string') {
      throw new ConflictError(stale);
    }
    const pull = await findPullRequestByNumber(this.#pool, repo, pr);
    const protection = this.#reviewGate.protectedMerges?.get(repo.toLowerCase());
    if (protection && !this.#githubApi) throw new ConflictError('Protected merges require live GitHub evidence.');
    if (!pull && !this.#githubApi && !this.#reviewGate.automatedReviewEnabled()) return;
    if (!pull || pull.caseId !== action.caseId || pull.state !== 'open' || pull.base !== base || pull.headSha !== headSha) {
      throw new ConflictError(stale);
    }
    const gate = await this.reviewGateFor(pull);
    if (gate.blocked) throw new ConflictError(gate.reason ?? 'Waiting for automated review to finish');
    if (pull.reviewStatus === 'changes_requested') throw new ConflictError('Changes requested. Resolve them and request a fresh review.');
    if (this.#githubApi) {
      const current = await this.#githubApi.getPull(repo, pr);
      if (current.head.sha !== headSha || current.base.ref !== base || (!current.merged && current.state !== 'open')) {
        throw new ConflictError(stale);
      }
      if (protection) {
        const [runs, reviews] = await Promise.all([
          this.#githubApi.listCheckRuns(repo, headSha),
          this.#githubApi.listReviews(repo, pr),
        ]);
        const reason = mergeBlocker(protection, headSha, current.user?.login, runs, reviews);
        if (reason) throw new ConflictError(reason);
      }
    }
  }

  async protectedMergeBlocker(action: Pick<Action, 'caseId' | 'target'>): Promise<string | null> {
    const repo = action.target.repo;
    if (typeof repo !== 'string' || !this.#reviewGate.protectedMerges?.has(repo.toLowerCase())) return null;
    try {
      await this.assertMergeAllowed(action);
      return null;
    } catch (error) {
      if (error instanceof ConflictError) return error.message;
      if (error instanceof GithubApiError) return 'Cannot verify protected merge evidence on GitHub.';
      throw error;
    }
  }

  /** Returns whether notifications for a `pr.merge` action should be held until automated review finishes. */
  async isReviewBlocking(action: Action): Promise<boolean> {
    const { repo, pr, base, headSha } = action.target;
    if (typeof repo !== 'string' || typeof pr !== 'number' || !base || !headSha) return true;
    const pull = await findPullRequestByNumber(this.#pool, repo, pr);
    if (!pull) return !!this.#githubApi || !!this.#reviewGate.protectedMerges?.has(repo.toLowerCase());
    return pull.caseId !== action.caseId || pull.state !== 'open' || pull.headSha !== headSha || pull.base !== base ||
      pull.reviewStatus === 'changes_requested' || (await this.reviewGateFor(pull)).blocked;
  }

  /**
   * Resolves pull request facts (`headSha`, `reviewerApproved`, and best-effort live touched paths)
   * for evidence- and path-aware policy evaluation (Phase 8.3).
   */
  async reviewFactsFor(
    repo: string,
    number: number,
  ): Promise<{ headSha: string | null; reviewerApproved: boolean | undefined; touchedPaths: string[] }> {
    const pull = await findPullRequestByNumber(this.#pool, repo, number);
    if (!pull) return { headSha: null, reviewerApproved: undefined, touchedPaths: [] };
    const staleHead = pull.headSha !== null && pull.reviewedHeadSha !== pull.headSha;
    const reviewerApproved =
      pull.reviewStatus === 'approved' && !staleHead
        ? true
        : pull.reviewStatus === 'changes_requested' && !staleHead
          ? false
          : undefined;
    let touchedPaths: string[] = [];
    if (this.#githubApi) {
      try {
        const files = await this.#githubApi.listPullFiles(pull.repo, pull.number);
        touchedPaths = files.map((file) => file.filename);
      } catch {
        // Fall back to verification artifacts when GitHub is unreachable or simulated.
      }
    }
    return { headSha: pull.headSha, reviewerApproved, touchedPaths };
  }

  /** Updates a tracked open PR's latest `head_sha` when GitHub reports a newer commit. */
  syncHead(pullId: string, headSha: string): Promise<boolean> {
    return syncPullRequestHead(this.#pool, pullId, headSha, GITHUB_INGRESS);
  }

  /** Throws NotFoundError for an unknown case. */
  async ofCase(caseId: string): Promise<PullRequestWithEvents[]> {
    await getCase(this.#pool, caseId);
    const pulls = await listPullRequestsOfCase(this.#pool, caseId);
    return Promise.all(pulls.map(async (pull) => ({ ...pull, reviewGate: await this.reviewGateFor(pull) })));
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
  async inspect(pullRequestId: string, patches = true): Promise<PullRequestInspection> {
    let pullRequest = await getPullRequest(this.#pool, pullRequestId);
    if (!this.#githubApi) {
      return {
        pullRequest: { ...pullRequest, reviewGate: await this.reviewGateFor(pullRequest) },
        live: false,
        title: null,
        body: null,
        draft: false,
        mergeable: null,
        headSha: pullRequest.headSha,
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
      if (headSha && pullRequest.state === 'open' && pullRequest.headSha !== headSha) {
        await syncPullRequestHead(this.#pool, pullRequest.id, headSha, GITHUB_INGRESS);
        pullRequest = await getPullRequest(this.#pool, pullRequestId);
      }
      const [checkRuns, combinedStatus] = await Promise.all([
        this.#githubApi.listCheckRuns(pullRequest.repo, headSha).catch(() => []),
        this.#githubApi.getCombinedStatus(pullRequest.repo, headSha).catch(() => ({ state: 'pending', statuses: [] })),
      ]);

      const files = rawFiles.map(normalizeFile);
      if (!patches) for (const file of files) file.patch = null;
      const plan = await latestApprovedPlan(this.#pool, pullRequest.caseId);
      const paths = Array.isArray(plan?.payload.plannedPaths)
        ? plan.payload.plannedPaths.filter((path): path is string => typeof path === 'string') : [];
      const outside = files.flatMap(file => file.previousFilename ? [file.previousFilename, file.filename] : [file.filename])
        .filter(path => !paths.some(pattern => matchesPath(pattern, path)));
      const protection = this.#reviewGate.protectedMerges?.get(pullRequest.repo.toLowerCase());
      const blocker = protection ? mergeBlocker(protection, headSha, pull.user?.login, checkRuns,
        await this.#githubApi.listReviews(pullRequest.repo, pullRequest.number)) : null;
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
        pullRequest: { ...pullRequest, reviewGate: await this.reviewGateFor(pullRequest) },
        live: true,
        ...(protection ? { protection: { blocker } } : {}),
        ...(plan && paths.length ? { planScope: { revision: plan.revision, outside } } : {}),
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
        pullRequest: { ...pullRequest, reviewGate: await this.reviewGateFor(pullRequest) },
        live: false,
        title: null,
        body: null,
        draft: false,
        mergeable: null,
        headSha: pullRequest.headSha,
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
    requireSafeFields(command.body);
    const pull = await getPullRequest(this.#pool, pullRequestId);
    if (command.verdict === 'approve') {
      const gate = await this.reviewGateFor(pull);
      if (gate.blocked) {
        throw new ConflictError(gate.reason ?? 'Waiting for automated review to finish before approving');
      }
    }
    if (command.verdict !== 'comment' && (!command.headSha || command.headSha !== pull.headSha)) {
      throw new ConflictError('Refresh and review the current commit before submitting a verdict.');
    }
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
        if (command.verdict !== 'comment') {
          const live = await this.#githubApi.getPull(pull.repo, pull.number);
          if (live.head.sha !== command.headSha || live.base.ref !== pull.base || live.state !== 'open') {
            throw new ConflictError('The pull request changed. Refresh and review the current commit.');
          }
        }
        const created = await this.#githubApi.createReview(pull.repo, pull.number, {
          event: VERDICT_TO_GITHUB[command.verdict],
          ...(pull.headSha ? { commit_id: pull.headSha } : {}),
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

    const kind = command.verdict === 'comment' || externalId.startsWith('comment:') ? 'comment' : 'review';
    const verdict = command.verdict === 'approve' ? 'approved' : command.verdict === 'changes_requested' ? 'changes_requested' : 'commented';
    const [stored] = await recordPullRequestEvents(
      this.#pool,
      pull,
      [
        {
          externalId,
          kind,
          author: command.by.id,
          body: kind === 'review' ? displayBody : command.verdict === 'comment' ? trimmedBody : 'Comment only · ' + githubBody,
          url,
          occurredAt: new Date(),
          ...(kind === 'review' ? { verdict, headSha: pull.headSha } : {}),
        },
      ],
      command.by,
    );
    return stored!;
  }
}
