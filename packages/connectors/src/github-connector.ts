import type { Action, CommitRef, JsonObject } from '@trimtab/core';
import { actionType } from './action-types.ts';
import type { ActionTypeSpec, Connector, ConnectorDescription, ConnectorResult, ExecutionContext, UndoMethod } from './connector.ts';
import { GitWorkspace, type CommitInfo } from './git-workspace.ts';
import { GithubApi, GithubApiError, type GithubComment } from './github-api.ts';

export interface GithubConnectorSettings {
  /** Used for the API and for pushing; agents never see it. */
  token: string;
  /** `owner/name` of every repository Trimtab may act on. */
  repos: readonly string[];
  /** Trimtab's working copies, one per repository at `<workspaceDir>/<owner>/<name>`. */
  workspaceDir: string;
  /** `https://api.github.com`, or a fake in tests. */
  apiUrl: string;
  /** Where repositories are pushed to, `<gitUrl>/<owner>/<name>.git`: `https://github.com`, or a local directory in tests. */
  gitUrl: string;
}

/** Ends every comment Trimtab posts, so a retry finds it and the pull request watcher skips it. */
export function actionMarker(actionId: string): string {
  return `<!-- trimtab-action:${actionId} -->`;
}

/** Ends the message of a commit that reverts a merge, so a retry finds it instead of reverting twice. */
export function revertMarker(actionId: string): string {
  return `Trimtab-Reverts-Action: ${actionId}`;
}

/** Finds the marker; its first group is the action's id. */
export const ACTION_MARKER = /<!-- trimtab-action:([0-9a-f-]{36}) -->/;

const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Pushes commits and works with pull requests on GitHub (ADR 0013). Credentials stay here: agents
 * commit in Trimtab's working copy and propose; this connector pushes and calls the API.
 */
export class GithubConnector implements Connector {
  readonly id = 'github';
  readonly actionTypes: readonly ActionTypeSpec[] = ['git.push', 'pr.open', 'pr.comment', 'pr.review', 'pr.merge', 'issue.comment', 'issue.close'].map(actionType);
  readonly undo: readonly UndoMethod[] = [
    { type: 'git.push', how: 'Puts the branch back where it was, or deletes it if the push created it', restores: true },
    { type: 'pr.open', how: 'Closes the pull request', restores: true },
    { type: 'pr.comment', how: 'Deletes the comment', restores: true },
    { type: 'pr.review', how: 'Deletes the review comment', restores: true },
    // The merge stays in the history, and whoever pulled or deployed in between saw it: a counter-action.
    { type: 'pr.merge', how: 'Pushes a commit to the base branch that reverts the merge', restores: false },
    { type: 'issue.comment', how: 'Deletes the comment', restores: true },
    { type: 'issue.close', how: 'Reopens the issue', restores: true },
  ];
  readonly #settings: GithubConnectorSettings;
  readonly #api: GithubApi;
  readonly #workspace: GitWorkspace;

  constructor(settings: GithubConnectorSettings) {
    this.#settings = settings;
    this.#api = new GithubApi({ token: settings.token, baseUrl: settings.apiUrl });
    this.#workspace = new GitWorkspace(settings);
  }

  describe(): ConnectorDescription {
    return {
      name: 'GitHub',
      real: true,
      details: [
        { label: 'Repositories', value: this.#settings.repos.join(', ') },
        { label: 'API', value: this.#settings.apiUrl },
        { label: 'Working copies', value: this.#settings.workspaceDir },
      ],
    };
  }

  /** Every repository must be visible to the token, and writable, or pushes and pull requests fail later. */
  async check(): Promise<string> {
    const readOnly: string[] = [];
    for (const repo of this.#settings.repos) if (!(await this.#api.canPush(repo))) readOnly.push(repo);
    if (readOnly.length > 0) throw new Error(`The token can't push to ${readOnly.join(', ')}`);
    return `The token can push to ${this.#settings.repos.join(', ')}`;
  }

  async compensate(original: Action, _context: ExecutionContext, undo: Action): Promise<ConnectorResult> {
    const repo = this.#allowedRepo(String(original.target.repo));
    const result = original.execution?.result ?? {};
    switch (original.type) {
      case 'git.push': {
        const branch = String(original.target.branch);
        const pushed = String(result.commit ?? original.payload.commit);
        const previous = typeof result.previous === 'string' ? result.previous : null;
        const reverted = await this.#workspace.revertPush(repo, branch, pushed, previous);
        const what = previous ? `back to ${previous.slice(0, 7)}` : 'deleted';
        return { summary: `${repo}:${branch} ${what}${reverted ? '' : ' already'}`, branch, restored: previous };
      }
      case 'pr.merge':
        return this.#revertMerge(repo, original, undo);
      case 'pr.open': {
        const number = Number(result.number);
        if (!Number.isInteger(number)) throw new Error('The pull request was never opened, so there is nothing to close');
        const pull = await this.#api.getPull(repo, number);
        if (pull.state === 'closed') return { summary: `${repo}#${number} was closed already`, url: pull.html_url };
        await this.#api.closePull(repo, number);
        return { summary: `Closed ${repo}#${number}`, url: pull.html_url };
      }
      case 'pr.comment':
      case 'pr.review': {
        if (typeof result.commentId !== 'number') throw new Error("The comment's id was not recorded; delete it on GitHub");
        const deleted = await this.#api.deleteComment(repo, result.commentId);
        return { summary: `${deleted ? 'Deleted' : 'Already deleted:'} the comment on ${repo}#${String(original.target.pr)}` };
      }
      case 'issue.comment': {
        if (typeof result.commentId !== 'number') throw new Error("The comment's id was not recorded; delete it on GitHub");
        const deleted = await this.#api.deleteComment(repo, result.commentId);
        return { summary: `${deleted ? 'Deleted' : 'Already deleted:'} the comment on ${repo}#${String(original.target.issue)}` };
      }
      case 'issue.close': {
        const number = Number(original.target.issue);
        const issue = await this.#api.getIssue(repo, number);
        if (issue.state === 'open') return { summary: `${repo}#${number} was open already`, url: issue.html_url };
        const reopened = await this.#api.reopenIssue(repo, number);
        return { summary: `Reopened ${repo}#${number}`, url: reopened.html_url };
      }
      default:
        throw new Error(`The GitHub connector can't undo ${original.type}`);
    }
  }

  async execute(action: Action, context: ExecutionContext): Promise<ConnectorResult> {
    const repo = this.#allowedRepo(String(action.target.repo));
    switch (action.type) {
      case 'git.push':
        return this.#push(repo, String(action.target.branch), String(action.payload.commit), context);
      case 'pr.open':
        return this.#open(action, repo, context);
      case 'pr.comment':
        return this.#comment(action, repo, Number(action.target.pr));
      case 'pr.review':
        return this.#review(action, repo, Number(action.target.pr), context);
      case 'pr.merge':
        return this.#merge(action, repo, Number(action.target.pr), typeof action.payload.method === 'string' ? action.payload.method : 'merge');
      case 'issue.comment':
        return this.#comment(action, repo, Number(action.target.issue));
      case 'issue.close':
        return this.#closeIssue(action, repo, Number(action.target.issue));
      default:
        throw new Error(`The GitHub connector does not carry out ${action.type}`);
    }
  }

  #allowedRepo(repo: string): string {
    if (!REPO_NAME.test(repo) || !this.#settings.repos.includes(repo)) {
      throw new Error(`Trimtab may not act on repository "${repo}"; configured: ${this.#settings.repos.join(', ') || 'none'}`);
    }
    return repo;
  }

  /** The commit as the timeline links it (ADR 0027). */
  #commitRef(repo: string, commit: CommitInfo): CommitRef & JsonObject {
    // Only a web host has commit pages; in tests the remote is a local directory.
    const web = /^https?:\/\//.test(this.#settings.gitUrl) ? this.#settings.gitUrl : null;
    return { repo, ...commit, url: web ? `${web}/${repo}/commit/${commit.sha}` : null };
  }

  async #revertMerge(repo: string, original: Action, undo: Action): Promise<ConnectorResult> {
    const result = original.execution?.result ?? {};
    const sha = result.sha;
    const base = result.base;
    if (typeof sha !== 'string' || typeof base !== 'string') {
      throw new Error(`The merge of ${repo}#${String(original.target.pr)} recorded no commit and base branch; revert it by hand`);
    }
    const method = typeof result.method === 'string' ? result.method : 'merge';
    const commits = typeof result.pullCommits === 'number' ? result.pullCommits : 1;
    const pr = String(original.target.pr);
    const reverted = await this.#workspace.revertMerge(
      repo,
      { base, sha, method, commits },
      `Revert "${repo}#${pr}"\n\nUndoes the merge of #${pr} (${sha.slice(0, 7)}), as asked in Trimtab: ${undo.reason}`,
      revertMarker(original.id),
    );
    const commit = this.#commitRef(repo, await this.#workspace.commitOnRemote(repo, base, reverted.commit));
    const summary = `Reverted ${repo}#${pr} on ${base} with ${reverted.commit.slice(0, 7)}${reverted.already ? ' (pushed before a retry)' : ''}`;
    return { summary, repo, commit: reverted.commit, commits: [commit] };
  }

  async #push(repo: string, branch: string, commit: string, context?: ExecutionContext): Promise<ConnectorResult> {
    const git = (args: string[]) => this.#workspace.git(repo, args);
    await git(['check-ref-format', '--branch', branch]).catch(() => {
      throw new Error(`"${branch}" is not a valid branch name`);
    });
    await git(['cat-file', '-e', `${commit}^{commit}`]).catch(() => {
      throw new Error(`Commit ${commit} is not in Trimtab's working copy of ${repo}; commit there before proposing the push`);
    });

    const remote = this.#workspace.remoteOf(repo);
    const ref = `refs/heads/${branch}`;
    const before = (await git(['ls-remote', remote, ref])).split(/\s/)[0] || null;
    const summary = `Pushed ${commit.slice(0, 7)} to ${repo}:${branch}`;
    if (before === commit) return { summary: `${summary} (already there)`, commit, branch };
    // Read before pushing: afterwards the remote's default branch may be the one just pushed.
    const commits = (await this.#workspace.commitsSince(repo, commit, before)).map((info) => this.#commitRef(repo, info));
    // No --force: a branch that moved elsewhere makes the push fail instead of losing commits.
    await git(['push', '--porcelain', remote, `${commit}:${ref}`]);
    await context?.recordPullRequestPush?.({ repo, branch, headSha: commit });
    return { summary, repo, commit, branch, previous: before, commits };
  }

  async #open(action: Action, repo: string, context: ExecutionContext): Promise<ConnectorResult> {
    const head = String(action.target.head);
    const base = String(action.target.base);
    const title = String(action.payload.title);
    const [existing] = await this.#api.findOpenPulls(repo, head, base);
    const pull =
      existing ??
      (await this.#api.createPull(repo, {
        title,
        body: `${typeof action.payload.body === 'string' ? `${action.payload.body}\n\n` : ''}---\nProposed by agent ${action.agentId} in Trimtab case ${context.case.reference}.`,
        head,
        base,
        // The default policy rates pr.open as harmless because it is a draft.
        draft: action.payload.draft !== false,
      }));
    await context.recordPullRequest({ repo, number: pull.number, url: pull.html_url, head, base, headSha: pull.head.sha ?? null, draft: pull.draft });
    const summary = `Pull request ${repo}#${pull.number}: ${existing ? `${existing.html_url} (was open already)` : title}`;
    return { summary, number: pull.number, url: pull.html_url, headSha: pull.head.sha ?? null };
  }

  async #review(action: Action, repo: string, number: number, context: ExecutionContext): Promise<ConnectorResult> {
    const rawVerdict = action.payload.verdict === 'approve' ? 'approve' : 'changes_requested';
    const verdict = rawVerdict === 'approve' ? 'approved' : 'changes_requested';
    const summaryText = String(action.payload.summary).trim();
    const findings = Array.isArray(action.payload.findings)
      ? action.payload.findings.filter((item): item is string => typeof item === 'string' && item.trim() !== '').map((item) => item.trim())
      : [];
    const headSha = action.payload.commit;
    if (typeof headSha !== 'string' || !/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(headSha)) {
      throw new Error('Review the exact commit before submitting a verdict');
    }

    const heading = rawVerdict === 'approve' ? '**Automated review — Approved**' : '**Automated review — Changes requested**';
    const parts = [heading, summaryText];
    if (findings.length > 0) {
      parts.push(findings.map((finding, idx) => `${idx + 1}. ${finding}`).join('\n'));
    }
    const cleanBody = parts.join('\n\n');
    const marker = actionMarker(action.id);
    const earlier = (await this.#api.listComments(repo, number)).find((comment) => comment.body.includes(marker));
    const comment = earlier ?? (await this.#api.createComment(repo, number, `${cleanBody}\n\n${marker}`));

    await context.recordPullRequestReview?.({
      repo,
      number,
      verdict,
      headSha,
      summary: summaryText,
      body: cleanBody,
      url: comment.html_url,
      externalId: `comment:${comment.id}`,
      actionId: action.id,
      agentId: action.agentId,
    });

    const shortSha = headSha ? ` (${headSha.slice(0, 7)})` : '';
    const summary = `${rawVerdict === 'approve' ? 'Approved' : 'Requested changes on'} ${repo}#${number}${shortSha}${earlier ? ' (posted before a retry)' : ''}`;
    return { summary, url: comment.html_url, commentId: comment.id, verdict, headSha };
  }

  async reconcile(action: Action): Promise<ConnectorResult | null> {
    if (action.type !== 'pr.comment' && action.type !== 'issue.comment') return null;
    const repo = this.#allowedRepo(String(action.target.repo));
    const number = Number(action.type === 'pr.comment' ? action.target.pr : action.target.issue);
    const comment = await this.#priorComment(action, repo, number);
    return comment ? { summary: `Comment on ${repo}#${number}`, url: comment.html_url, commentId: comment.id } : null;
  }

  async #priorComment(action: Action, repo: string, number: number): Promise<GithubComment | null> {
    // A public marker can be copied. Only accept one exact comment from the authenticated account.
    const marker = actionMarker(action.id);
    const matches = (await this.#api.listComments(repo, number)).filter(item => item.body.includes(marker));
    const comment = matches[0];
    if (!comment) return null;
    const login = await this.#api.currentLogin();
    if (matches.length !== 1 || !login || comment.user?.login !== login || !Number.isSafeInteger(comment.id) ||
        comment.id <= 0 || !comment.html_url || comment.body !== `${String(action.payload.body)}\n\n${marker}`) {
      throw new Error('Cannot verify the GitHub comment for this action');
    }
    return comment;
  }

  async #comment(action: Action, repo: string, number: number): Promise<ConnectorResult> {
    const earlier = await this.#priorComment(action, repo, number);
    const comment = earlier ?? (await this.#api.createComment(repo, number, `${String(action.payload.body)}\n\n${actionMarker(action.id)}`));
    return { summary: `Comment on ${repo}#${number}${earlier ? ' (posted before a retry)' : ''}`, url: comment.html_url, commentId: comment.id };
  }

  async #closeIssue(action: Action, repo: string, number: number): Promise<ConnectorResult> {
    const issue = await this.#api.getIssue(repo, number);
    let commentId: number | undefined;
    if (typeof action.payload.comment === 'string' && action.payload.comment.trim() !== '') {
      const marker = actionMarker(action.id);
      const earlier = (await this.#api.listComments(repo, number)).find((comment) => comment.body.includes(marker));
      const posted = earlier ?? (await this.#api.createComment(repo, number, `${action.payload.comment}\n\n${marker}`));
      commentId = posted.id;
    }
    if (issue.state === 'closed') {
      return { summary: `${repo}#${number} was closed already`, url: issue.html_url, ...(commentId !== undefined ? { commentId } : {}) };
    }
    const closed = await this.#api.closeIssue(repo, number);
    return { summary: `Closed ${repo}#${number}`, url: closed.html_url, ...(commentId !== undefined ? { commentId } : {}) };
  }

  async #merge(action: Action, repo: string, pr: number, method: string): Promise<ConnectorResult> {
    const pull = await this.#api.getPull(repo, pr);
    const expected = action.target.headSha;
    if (typeof expected !== 'string' || expected !== pull.head.sha || action.target.base !== pull.base.ref) {
      throw new Error('Merge target changed. Request a fresh review of the current base and commit.');
    }
    if (pull.merged) return { summary: `${repo}#${pr} was merged already`, url: pull.html_url };
    if (pull.state === 'closed') throw new Error(`${repo}#${pr} is closed without being merged`);
    // pr.open opens drafts, and GitHub refuses to merge one. Approving the merge makes it ready.
    if (pull.draft) await this.#api.markReadyForReview(pull);
    const merged = await this.#api.mergePull(repo, pr, method, expected).catch((error: unknown) => {
      if (error instanceof GithubApiError && error.status === 409) {
        throw new Error('GitHub rejected the expected commit. Request a fresh review.', { cause: error });
      }
      throw error;
    });
    if (!merged.merged) throw new Error('GitHub did not merge the pull request. Inspect branch protection and request a fresh review.');
    const base = pull.base.ref;
    // What undoing needs (ADR 0027): the commit on base, the method, and for a rebase how many commits it put there.
    const recorded = { summary: `Merged ${repo}#${pr} (${method})`, url: pull.html_url, repo, sha: merged.sha, base, method, pullCommits: pull.commits ?? 1 };
    try {
      return { ...recorded, commits: [this.#commitRef(repo, await this.#workspace.commitOnRemote(repo, base, merged.sha))] };
    } catch (error) {
      // The merge happened; only the link to its commit is missing, which is no reason to fail the action.
      return { ...recorded, commitsNotLinked: error instanceof Error ? error.message : String(error) };
    }
  }
}
