import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export interface GitWorkspaceSettings {
  /** Used for fetching and pushing; never written to a repository's config. */
  token: string;
  /** Trimtab's working copies, one per repository at `<workspaceDir>/<owner>/<name>`. */
  workspaceDir: string;
  /** Where repositories live, `<gitUrl>/<owner>/<name>.git`: `https://github.com`, or a local directory in tests. */
  gitUrl: string;
}

/**
 * Trimtab's working copies of the repositories agents work on (ADR 0013, ADR 0010). Everything
 * that talks to the remote runs here, with Trimtab's token; agents only ever see their worktree.
 */
export class GitWorkspace {
  readonly #settings: GitWorkspaceSettings;

  constructor(settings: GitWorkspaceSettings) {
    this.#settings = settings;
  }

  workingCopyOf(repo: string): string {
    const dir = join(this.#settings.workspaceDir, ...repo.split('/'));
    if (!existsSync(dir)) throw new Error(`There is no working copy of ${repo} at ${dir}`);
    return dir;
  }

  remoteOf(repo: string): string {
    return `${this.#settings.gitUrl}/${repo}.git`;
  }

  /** Runs git in the repository's working copy. */
  git(repo: string, args: string[]): Promise<string> {
    return this.#git(this.workingCopyOf(repo), args);
  }

  /**
   * Gives a run its own worktree on `branch`: the existing branch if an earlier run made it,
   * otherwise a new one from the remote's current default branch.
   */
  async addWorktree(repo: string, dir: string, branch: string): Promise<void> {
    const git = (args: string[]) => this.git(repo, args);
    await git(['check-ref-format', '--branch', branch]);
    const exists = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(
      () => true,
      () => false,
    );
    if (exists) {
      await git(['worktree', 'add', dir, branch]);
      return;
    }
    const base = await git(['symbolic-ref', '--short', 'HEAD']);
    await git(['fetch', '--quiet', this.remoteOf(repo), base]);
    await git(['worktree', 'add', '-b', branch, dir, 'FETCH_HEAD']);
  }

  /** Removes a run's worktree; its commits stay on its branch. Uncommitted changes are lost. */
  async removeWorktree(repo: string, dir: string): Promise<void> {
    await this.git(repo, ['worktree', 'remove', '--force', dir]);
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
