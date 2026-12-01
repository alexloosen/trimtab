import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** System variables git needs without leaking Trimtab's database URL, encryption keys, or connector secrets. */
const GIT_SYSTEM_VARIABLES = [
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USERNAME',
  'USER',
  'LANG',
  'LC_ALL',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'SSL_CERT_FILE',
  'SSL_CERT_DIR',
];

function safeGitEnv(source: NodeJS.ProcessEnv): Record<string, string> {
  const allowed = new Set(GIT_SYSTEM_VARIABLES.map((name) => name.toUpperCase()));
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && allowed.has(name.toUpperCase())) env[name] = value;
  }
  return env;
}

/** A commit as git describes it; the connector adds the repository and its web address. */
export interface CommitInfo {
  sha: string;
  subject: string;
  author: string;
  committedAt: string;
}

/** A merge to revert, and how it was made, which says how to revert it. */
export interface MergeToRevert {
  base: string;
  /** The commit the merge left on base: the merge commit, the squashed commit, or the last rebased one. */
  sha: string;
  /** For a rebase: how many commits it put on base. */
  commits: number;
  method: string;
}

/** Who Trimtab's own commits are by, e.g. a revert. */
const TRIMTAB_IDENTITY = ['-c', 'user.name=Trimtab', '-c', 'user.email=trimtab@trimtab.invalid'];
const LOG_FORMAT = '--format=%H%x1f%s%x1f%an%x1f%cI';
const MAX_COMMITS = 100;

function parseCommit(line: string): CommitInfo {
  const [sha = '', subject = '', author = '', committedAt = ''] = line.split('\x1f');
  return { sha, subject, author, committedAt };
}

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

  /**
   * The commits `commit` brings to a branch that was at `since`, newest first, at most 100. For a new
   * branch (`since` null), the commits that aren't on the remote's default branch.
   */
  async commitsSince(repo: string, commit: string, since: string | null): Promise<CommitInfo[]> {
    const exclude = since ?? (await this.#remoteDefaultHead(repo));
    const range = exclude ? [commit, `^${exclude}`] : [commit];
    const log = await this.git(repo, ['log', `--max-count=${MAX_COMMITS}`, LOG_FORMAT, ...range]);
    return log.split('\n').filter(Boolean).map(parseCommit);
  }

  /** One commit of a branch on the remote, fetched first: e.g. the one a merge made. */
  async commitOnRemote(repo: string, branch: string, sha: string): Promise<CommitInfo> {
    await this.git(repo, ['fetch', '--quiet', this.remoteOf(repo), `refs/heads/${branch}`]);
    return parseCommit(await this.git(repo, ['log', '-1', LOG_FORMAT, sha]));
  }

  /**
   * Undoes a merge (ADR 0027) with a revert commit on top of base, pushed without force, so it lands
   * only on what base is now. `marker` goes into the commit message: a retry finds the revert it
   * pushed before instead of reverting twice. Throws, with the reason, if the merge is no longer on
   * base or the revert conflicts with what changed since.
   */
  async revertMerge(repo: string, merge: MergeToRevert, message: string, marker: string): Promise<{ commit: string; already: boolean }> {
    const git = (args: string[]) => this.git(repo, args);
    const remote = this.remoteOf(repo);
    const ref = `refs/heads/${merge.base}`;
    await git(['fetch', '--quiet', remote, ref]);
    const tip = await git(['rev-parse', 'FETCH_HEAD']);
    const earlier = await git(['log', '-1', '--format=%H', '--fixed-strings', `--grep=${marker}`, tip, `^${merge.sha}`]).catch(() => '');
    if (earlier) return { commit: earlier, already: true };
    await git(['merge-base', '--is-ancestor', merge.sha, tip]).catch(() => {
      throw new Error(`${merge.sha.slice(0, 7)} is no longer on ${merge.base}; someone rewrote it, so undo it by hand`);
    });

    const dir = join(tmpdir(), `trimtab-revert-${randomUUID()}`);
    await git(['worktree', 'add', '--quiet', '--detach', dir, tip]);
    try {
      const inWorktree = (args: string[]) => this.#git(dir, args);
      const parents = (await inWorktree(['rev-list', '--parents', '-n', '1', merge.sha])).split(' ').length - 1;
      const revert =
        parents > 1
          ? ['revert', '--no-commit', '-m', '1', merge.sha]
          : merge.method === 'rebase' && merge.commits > 1
            ? ['revert', '--no-commit', `${merge.sha}~${merge.commits}..${merge.sha}`]
            : ['revert', '--no-commit', merge.sha];
      await inWorktree([...TRIMTAB_IDENTITY, ...revert]).catch((error: unknown) => {
        throw new Error(`Reverting conflicts with what changed on ${merge.base} since the merge; revert it by hand`, { cause: error });
      });
      await inWorktree([...TRIMTAB_IDENTITY, 'commit', '--quiet', '--allow-empty', '-m', message, '-m', marker]);
      const commit = await inWorktree(['rev-parse', 'HEAD']);
      // No --force: if base moved while reverting, the push fails and the undo can be tried again.
      await inWorktree(['push', '--porcelain', remote, `${commit}:${ref}`]);
      return { commit, already: false };
    } finally {
      await git(['worktree', 'remove', '--force', dir]).catch(() => undefined);
    }
  }

  /** The commit the remote's default branch is at, fetched so it can be compared with; null for an empty remote. */
  async #remoteDefaultHead(repo: string): Promise<string | null> {
    const head = (await this.git(repo, ['ls-remote', this.remoteOf(repo), 'HEAD'])).split(/\s/)[0] || null;
    if (!head) return null;
    const known = await this.git(repo, ['cat-file', '-e', `${head}^{commit}`]).then(
      () => true,
      () => false,
    );
    if (!known) await this.git(repo, ['fetch', '--quiet', this.remoteOf(repo), 'HEAD']);
    return head;
  }

  /** Removes a run's worktree; its commits stay on its branch. Uncommitted changes are lost. */
  async removeWorktree(repo: string, dir: string): Promise<void> {
    await this.git(repo, ['worktree', 'remove', '--force', resolve(dir)]);
  }

  /** Runs git with the token in a header, passed through the environment: never in arguments, URLs or the clone's config. */
  async #git(cwd: string, args: string[]): Promise<string> {
    const basic = Buffer.from(`x-access-token:${this.#settings.token}`).toString('base64');
    const env = {
      ...safeGitEnv(process.env),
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
