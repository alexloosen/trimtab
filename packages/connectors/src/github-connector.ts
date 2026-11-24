import type { Action } from '@trimtab/core';
import { actionType } from './action-types.ts';
import type { ActionTypeSpec, Connector, ConnectorResult, ExecutionContext } from './connector.ts';
import { GitWorkspace } from './git-workspace.ts';
import { GithubApi } from './github-api.ts';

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

/** Finds the marker; its first group is the action's id. */
export const ACTION_MARKER = /<!-- trimtab-action:([0-9a-f-]{36}) -->/;

const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Pushes commits and works with pull requests on GitHub (ADR 0013). Credentials stay here: agents
 * commit in Trimtab's working copy and propose; this connector pushes and calls the API.
 */
export class GithubConnector implements Connector {
  readonly id = 'github';
  readonly actionTypes: readonly ActionTypeSpec[] = ['git.push', 'pr.open', 'pr.comment', 'pr.merge'].map(actionType);
  /** A merge is undone by a revert commit, which is new work for a person, not a compensation. */
  readonly undoableTypes = ['git.push', 'pr.open', 'pr.comment'] as const;
  readonly #settings: GithubConnectorSettings;
  readonly #api: GithubApi;
  readonly #workspace: GitWorkspace;

  constructor(settings: GithubConnectorSettings) {
    this.#settings = settings;
    this.#api = new GithubApi({ token: settings.token, baseUrl: settings.apiUrl });
    this.#workspace = new GitWorkspace(settings);
  }

  async compensate(original: Action): Promise<ConnectorResult> {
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
      case 'pr.open': {
        const number = Number(result.number);
        if (!Number.isInteger(number)) throw new Error('The pull request was never opened, so there is nothing to close');
        const pull = await this.#api.getPull(repo, number);
        if (pull.state === 'closed') return { summary: `${repo}#${number} was closed already`, url: pull.html_url };
        await this.#api.closePull(repo, number);
        return { summary: `Closed ${repo}#${number}`, url: pull.html_url };
      }
      case 'pr.comment': {
        if (typeof result.commentId !== 'number') throw new Error("The comment's id was not recorded; delete it on GitHub");
        const deleted = await this.#api.deleteComment(repo, result.commentId);
        return { summary: `${deleted ? 'Deleted' : 'Already deleted:'} the comment on ${repo}#${String(original.target.pr)}` };
      }
      default:
        throw new Error(`The GitHub connector can't undo ${original.type}`);
    }
  }

  async execute(action: Action, context: ExecutionContext): Promise<ConnectorResult> {
    const repo = this.#allowedRepo(String(action.target.repo));
    switch (action.type) {
      case 'git.push':
        return this.#push(repo, String(action.target.branch), String(action.payload.commit));
      case 'pr.open':
        return this.#open(action, repo, context);
      case 'pr.comment':
        return this.#comment(action, repo);
      case 'pr.merge':
        return this.#merge(repo, Number(action.target.pr), typeof action.payload.method === 'string' ? action.payload.method : 'merge');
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

  async #push(repo: string, branch: string, commit: string): Promise<ConnectorResult> {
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
    // No --force: a branch that moved elsewhere makes the push fail instead of losing commits.
    await git(['push', '--porcelain', remote, `${commit}:${ref}`]);
    return { summary, commit, branch, previous: before };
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
    await context.recordPullRequest({ repo, number: pull.number, url: pull.html_url, head, base });
    const summary = `Pull request ${repo}#${pull.number}: ${existing ? `${existing.html_url} (was open already)` : title}`;
    return { summary, number: pull.number, url: pull.html_url };
  }

  async #comment(action: Action, repo: string): Promise<ConnectorResult> {
    const pr = Number(action.target.pr);
    const marker = actionMarker(action.id);
    const earlier = (await this.#api.listComments(repo, pr)).find((comment) => comment.body.includes(marker));
    const comment = earlier ?? (await this.#api.createComment(repo, pr, `${String(action.payload.body)}\n\n${marker}`));
    return { summary: `Comment on ${repo}#${pr}${earlier ? ' (posted before a retry)' : ''}`, url: comment.html_url, commentId: comment.id };
  }

  async #merge(repo: string, pr: number, method: string): Promise<ConnectorResult> {
    const pull = await this.#api.getPull(repo, pr);
    if (pull.merged) return { summary: `${repo}#${pr} was merged already`, url: pull.html_url };
    if (pull.state === 'closed') throw new Error(`${repo}#${pr} is closed without being merged`);
    // pr.open opens drafts, and GitHub refuses to merge one. Approving the merge makes it ready.
    if (pull.draft) await this.#api.markReadyForReview(pull);
    const merged = await this.#api.mergePull(repo, pr, method);
    return { summary: `Merged ${repo}#${pr} (${method})`, url: pull.html_url, sha: merged.sha };
  }
}
