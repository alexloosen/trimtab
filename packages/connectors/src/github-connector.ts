import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import type { Action } from '@trimtab/core';
import { actionType } from './action-types.ts';
import type { ActionTypeSpec, Connector, ConnectorResult, ExecutionContext } from './connector.ts';
import { GithubApi } from './github-api.ts';

const run = promisify(execFile);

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

export const ACTION_MARKER = /<!-- trimtab-action:[0-9a-f-]{36} -->/;

const REPO_NAME = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * Pushes commits and works with pull requests on GitHub (ADR 0013). Credentials stay here: agents
 * commit in Trimtab's working copy and propose; this connector pushes and calls the API.
 */
export class GithubConnector implements Connector {
  readonly id = 'github';
  readonly actionTypes: readonly ActionTypeSpec[] = ['git.push', 'pr.open', 'pr.comment', 'pr.merge'].map(actionType);
  readonly #settings: GithubConnectorSettings;
  readonly #api: GithubApi;

  constructor(settings: GithubConnectorSettings) {
    this.#settings = settings;
    this.#api = new GithubApi({ token: settings.token, baseUrl: settings.apiUrl });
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
    const workingCopy = join(this.#settings.workspaceDir, ...repo.split('/'));
    if (!existsSync(workingCopy)) throw new Error(`There is no working copy of ${repo} at ${workingCopy}`);
    const git = (args: string[]) => this.#git(workingCopy, args);
    await git(['check-ref-format', '--branch', branch]).catch(() => {
      throw new Error(`"${branch}" is not a valid branch name`);
    });
    await git(['cat-file', '-e', `${commit}^{commit}`]).catch(() => {
      throw new Error(`Commit ${commit} is not in Trimtab's working copy of ${repo}; commit there before proposing the push`);
    });

    const remote = `${this.#settings.gitUrl}/${repo}.git`;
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
    return { summary: `Comment on ${repo}#${pr}${earlier ? ' (posted before a retry)' : ''}`, url: comment.html_url };
  }

  async #merge(repo: string, pr: number, method: string): Promise<ConnectorResult> {
    const pull = await this.#api.getPull(repo, pr);
    if (pull.merged) return { summary: `${repo}#${pr} was merged already`, url: pull.html_url };
    if (pull.state === 'closed') throw new Error(`${repo}#${pr} is closed without being merged`);
    const merged = await this.#api.mergePull(repo, pr, method);
    return { summary: `Merged ${repo}#${pr} (${method})`, url: pull.html_url, sha: merged.sha };
  }

  /** Runs git with the token in a header, passed through the environment: never in arguments, URLs or the clone's config. */
  async #git(cwd: string, args: string[]): Promise<string> {
    const basic = Buffer.from(`x-access-token:${this.#settings.token}`).toString('base64');
    const env = {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'http.extraHeader',
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
      // Only the token above: no credentials of whoever runs the server.
      GIT_CONFIG_KEY_1: 'credential.helper',
      GIT_CONFIG_VALUE_1: '',
    };
    try {
      const { stdout } = await run('git', args, { cwd, env, timeout: 120_000 });
      return stdout.trim();
    } catch (error) {
      const stderr = (error as { stderr?: string }).stderr?.trim();
      throw new Error(`git ${args[0]} failed${stderr ? `: ${stderr}` : ''}`, { cause: error });
    }
  }
}
