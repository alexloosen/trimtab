import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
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
    const dir = this.#dirOf(repo);
    if (!existsSync(dir)) throw new Error(`There is no working copy of ${repo} at ${dir}`);
    return dir;
  }

  /** Clones the repository into its working copy, unless it is there already. */
  async clone(repo: string): Promise<'cloned' | 'exists'> {
    const dir = this.#dirOf(repo);
    if (existsSync(dir)) return 'exists';
    await mkdir(dirname(dir), { recursive: true });
    await this.#git(dirname(dir), ['clone', '--quiet', this.remoteOf(repo), dir]);
    return 'cloned';
  }

  /**
   * Puts the working copy back to the remote's default branch: worktrees and local `agent/*`
   * branches are removed. Returns the branches it deleted.
   */
  async resetToRemote(repo: string): Promise<string[]> {
    const git = (args: string[]) => this.git(repo, args);
    const base = await git(['symbolic-ref', '--short', 'HEAD']);
    await git(['fetch', '--quiet', this.remoteOf(repo), base]);
    await git(['checkout', '--quiet', '--force', '-B', base, 'FETCH_HEAD']);
    const own = resolve(this.workingCopyOf(repo));
    for (const line of (await git(['worktree', 'list', '--porcelain'])).split('\n')) {
      const path = line.startsWith('worktree ') ? line.slice('worktree '.length) : null;
      // Left over from runs that didn't end cleanly; the working copy itself stays.
      if (path && resolve(path) !== own) await git(['worktree', 'remove', '--force', path]).catch(() => undefined);
    }
    await git(['worktree', 'prune']);
    const branches = (await git(['for-each-ref', '--format=%(refname:short)', 'refs/heads/agent/'])).split('\n').filter(Boolean);
    if (branches.length > 0) await git(['branch', '--quiet', '-D', ...branches]);
    return branches;
  }

  /** Force-pushes a tag of the remote onto its default branch: the demo starts from scratch. */
  async forceDefaultBranchTo(repo: string, tag: string): Promise<void> {
    const git = (args: string[]) => this.git(repo, args);
    const base = await git(['symbolic-ref', '--short', 'HEAD']);
    await git(['fetch', '--quiet', this.remoteOf(repo), `+refs/tags/${tag}:refs/tags/${tag}`]);
    await git(['push', '--quiet', '--force', this.remoteOf(repo), `refs/tags/${tag}^{commit}:refs/heads/${base}`]);
  }

  #dirOf(repo: string): string {
    // Absolute, because git resolves a relative clone target against the directory it runs in.
    return resolve(this.#settings.workspaceDir, ...repo.split('/'));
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
      await git(['worktree', 'add', resolve(dir), branch]);
      return;
    }
    const base = await git(['symbolic-ref', '--short', 'HEAD']);
    await git(['fetch', '--quiet', this.remoteOf(repo), base]);
    await git(['worktree', 'add', '-b', branch, resolve(dir), 'FETCH_HEAD']);
  }

  /**
   * Undoes a push (ADR 0017): the branch goes back to `previous`, or is deleted if the push created
   * it. Only if the branch is still at `pushed` (a lease): commits pushed on top since are never lost.
   * Returns false if the branch is back already.
   */
  async revertPush(repo: string, branch: string, pushed: string, previous: string | null): Promise<boolean> {
    const ref = `refs/heads/${branch}`;
    const remote = this.remoteOf(repo);
    const now = (await this.git(repo, ['ls-remote', remote, ref])).split(/\s/)[0] || null;
    if (now === previous) return false;
    try {
      await this.git(repo, ['push', '--porcelain', `--force-with-lease=${ref}:${pushed}`, remote, `${previous ?? ''}:${ref}`]);
    } catch (error) {
      throw new Error(`${branch} is no longer at ${pushed.slice(0, 7)}; someone pushed since, so undo it by hand`, { cause: error });
    }
    return true;
  }

  /** Removes a run's worktree; its commits stay on its branch. Uncommitted changes are lost. */
  async removeWorktree(repo: string, dir: string): Promise<void> {
    await this.git(repo, ['worktree', 'remove', '--force', resolve(dir)]);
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
