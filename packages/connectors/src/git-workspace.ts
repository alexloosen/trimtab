import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const DEFAULT_GIT_TIMEOUT_MS = 120_000;
/** Large repositories (e.g. game repos) need more than 2 minutes for initial clone, fetch, or first checkout. */
const NETWORK_GIT_TIMEOUT_MS = 15 * 60_000;
const GIT_MAX_BUFFER = 16 * 1024 * 1024;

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

/** Result of committing changes inside a managed run's host worktree. */
export interface WorktreeCommitResult {
  commit: string;
  filesChanged: number;
  summary: string;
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
export const MAX_ISOLATED_BUNDLE_BYTES = 16 * 1024 * 1024;
const COMMIT = /^[0-9a-f]{40}$/;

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
  readonly #cloning = new Map<string, Promise<'cloned' | 'exists'>>();

  constructor(settings: GitWorkspaceSettings) {
    this.#settings = settings;
  }

  workingCopyOf(repo: string): string {
    const dir = this.#dirOf(repo);
    if (!existsSync(dir)) throw new Error(`There is no working copy of ${repo} at ${dir}`);
    return dir;
  }

  /**
   * Clones the repository into its working copy, unless a valid working copy is there already
   * (serialized per repo). Clones into a sibling staging folder first so an interrupted clone never
   * leaves a corrupt directory behind. For HTTP(S) remotes, uses a blobless partial clone so
   * multi-gigabyte historical binary assets aren't downloaded up front.
   */
  async clone(repo: string): Promise<'cloned' | 'exists'> {
    const dir = this.#dirOf(repo);
    if (await this.#hasValidWorkingCopy(dir)) return 'exists';
    const inFlight = this.#cloning.get(repo);
    if (inFlight) return inFlight;
    const task = (async (): Promise<'cloned' | 'exists'> => {
      if (await this.#hasValidWorkingCopy(dir)) return 'exists';
      // Remove any broken leftover from an earlier interrupted clone.
      if (existsSync(dir)) await rm(dir, { recursive: true, force: true });
      await mkdir(dirname(dir), { recursive: true });
      const staging = `${dir}.cloning-${randomUUID()}`;
      const remote = this.remoteOf(repo);
      const isHttp = /^https?:\/\//i.test(remote);
      try {
        if (isHttp) {
          // Blobless + no-checkout clone downloads only commits and trees; worktree checkout fetches HEAD blobs on demand.
          await this.#git(dirname(dir), ['clone', '--quiet', '--filter=blob:none', '--no-checkout', remote, staging], NETWORK_GIT_TIMEOUT_MS).catch(
            async () => {
              await rm(staging, { recursive: true, force: true });
              await this.#git(dirname(dir), ['clone', '--quiet', '--no-checkout', remote, staging], NETWORK_GIT_TIMEOUT_MS);
            },
          );
        } else {
          await this.#git(dirname(dir), ['clone', '--quiet', remote, staging], NETWORK_GIT_TIMEOUT_MS);
        }
        await rename(staging, dir);
        return 'cloned';
      } catch (error) {
        await rm(staging, { recursive: true, force: true }).catch(() => undefined);
        throw error;
      }
    })().finally(() => {
      this.#cloning.delete(repo);
    });
    this.#cloning.set(repo, task);
    return task;
  }

  async #hasValidWorkingCopy(dir: string): Promise<boolean> {
    if (!existsSync(join(dir, '.git'))) return false;
    return this.#git(dir, ['rev-parse', '--verify', '--quiet', 'HEAD'])
      .then(() => true)
      .catch(() => false);
  }

  /** The working copy's default branch name (e.g. `main` or `develop`). */
  async defaultBranchOf(repo: string): Promise<string> {
    await this.clone(repo);
    return this.git(repo, ['symbolic-ref', '--short', 'HEAD']);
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
  git(repo: string, args: string[], timeoutMs = DEFAULT_GIT_TIMEOUT_MS): Promise<string> {
    return this.#git(this.workingCopyOf(repo), args, timeoutMs);
  }

  /** Copy one commit, with no origin, shared objects or writable link back to the host repository. */
  async addIsolatedCheckout(repo: string, dir: string, branch: string, pull?: { pr: number; headSha: string }): Promise<string> {
    if (pull && (!Number.isSafeInteger(pull.pr) || pull.pr < 1 || !COMMIT.test(pull.headSha))) throw new Error('Invalid PR revision');
    await this.clone(repo);
    await this.git(repo, ['check-ref-format', '--branch', branch]);
    // FETCH_HEAD is shared by concurrent runs. Each snapshot needs its own immutable input.
    const ref = 'refs/trimtab/snapshots/' + randomUUID();
    const source = pull ? `refs/pull/${pull.pr}/head` : 'refs/heads/' + await this.defaultBranchOf(repo);
    await this.git(repo, ['fetch', '--quiet', '--no-write-fetch-head', '--no-tags', this.remoteOf(repo), source + ':' + ref], NETWORK_GIT_TIMEOUT_MS);
    try {
      const sha = await this.git(repo, ['rev-parse', '--verify', ref + '^{commit}']);
      if (pull && sha !== pull.headSha) throw new Error('PR head changed. Request a fresh review.');
      await mkdir(dir);
      await this.#git(dir, ['init', '--quiet', '--template=']);
      await this.#git(dir, ['fetch', '--quiet', '--no-write-fetch-head', '--depth=1', '--no-tags',
        resolve(this.workingCopyOf(repo)), ref], NETWORK_GIT_TIMEOUT_MS);
      await this.#git(dir, ['-c', 'core.autocrlf=false', 'checkout', '--quiet', '-b', branch, sha]);
      return sha;
    } finally {
      await this.git(repo, ['update-ref', '-d', ref]);
    }
  }

  /** Import objects only. Never invoke host Git in a directory that an agent could have modified. */
  async importIsolatedCommit(repo: string, base: string, commit: string, bundle: Buffer): Promise<void> {
    if (!COMMIT.test(base) || !COMMIT.test(commit) || base === commit) throw new Error('Expected a new commit from this checkout');
    const end = bundle.indexOf('\n\n');
    if (bundle.length > MAX_ISOLATED_BUNDLE_BYTES || end < 0 || end > 8192) throw new Error('Invalid isolated Git bundle');
    const header = bundle.subarray(0, end).toString().split('\n');
    if (header[0] !== '# v2 git bundle' || header.length !== 3 || !header[1]?.startsWith('-' + base + ' ')) {
      throw new Error('The isolated commit must start at the assigned base');
    }
    if (header[2] !== commit + ' HEAD') throw new Error('Propose the exact commit at HEAD');

    const dir = await mkdtemp(join(tmpdir(), 'trimtab-import-'));
    try {
      const file = join(dir, 'input.bundle');
      await writeFile(file, bundle, { flag: 'wx' });
      await this.#git(dir, ['init', '--bare', '--quiet', '--template=']);
      await this.#git(dir, ['fetch', '--quiet', '--no-tags', '--depth=1', this.workingCopyOf(repo), base + ':refs/heads/base']);
      await this.#git(dir, ['-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', file, 'HEAD:refs/heads/result']);
      const parents = await this.#git(dir, ['rev-list', '--parents', '--max-count=' + (MAX_COMMITS + 1), commit, '^' + base]);
      const path = parents.split('\n');
      if (path.length > MAX_COMMITS || path.some((line, index) => {
        const [sha, parent, extra] = line.split(' ');
        return extra !== undefined || !sha || parent !== (path[index + 1]?.split(' ')[0] ?? base);
      })) throw new Error('Expected a linear history from the assigned base');
      // Pending approvals can outlive the disposable checkout and Git's loose object grace period.
      // Fetch only the validated tip. No working branch or remote ref changes here.
      await this.git(repo, ['-c', 'fetch.fsckObjects=true', 'fetch', '--quiet', '--no-tags', '--no-write-fetch-head',
        dir, 'refs/heads/result:refs/trimtab/isolated/' + commit]);
    } catch (error) {
      // Git diagnostics can quote arbitrary text from a bundle.
      throw new Error('Could not verify the isolated Git bundle against its base', { cause: error });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  /**
   * Attaches a linked worktree for a pull request commit without duplicating the repository's
   * object store. Fetches the exact PR head (verifying `pull.headSha`) and `origin/<pull.base>`
   * so `git diff origin/<base>...HEAD` works in both read-only review runs and writable revisions.
   */
  async addPullWorktree(
    repo: string,
    dir: string,
    pull: { pr: number; base: string; headSha: string },
    options: { readOnly?: boolean; branch?: string } = {},
  ): Promise<void> {
    if (!Number.isSafeInteger(pull.pr) || pull.pr < 1 || !COMMIT.test(pull.headSha)) throw new Error('Invalid PR revision');
    await this.clone(repo);
    const git = (args: string[], timeoutMs = DEFAULT_GIT_TIMEOUT_MS) => this.git(repo, args, timeoutMs);
    const id = randomUUID();
    const headRef = 'refs/trimtab/pull-head-' + id;
    const remote = this.remoteOf(repo);
    try {
      await git(['fetch', '--quiet', '--no-write-fetch-head', '--no-tags', remote, `refs/pull/${pull.pr}/head:${headRef}`], NETWORK_GIT_TIMEOUT_MS);
      const fetched = await git(['rev-parse', '--verify', headRef + '^{commit}']);
      if (fetched !== pull.headSha) throw new Error('PR head changed. Request a fresh review.');
      await git(['fetch', '--quiet', '--no-write-fetch-head', '--no-tags', remote, `+refs/heads/${pull.base}:refs/remotes/origin/${pull.base}`], NETWORK_GIT_TIMEOUT_MS)
        .catch(() => undefined);
      // On blobless partial clones (--filter=blob:none), prefetch both sides of the PR diff while
      // Trimtab still has network/token access so offline agents can run `git diff origin/<base>...HEAD`.
      await git(['diff', '--numstat', `origin/${pull.base}...${pull.headSha}`], NETWORK_GIT_TIMEOUT_MS).catch(() => undefined);
      await git(['worktree', 'prune']).catch(() => undefined);
      if (options.readOnly !== false) {
        await git(['worktree', 'add', '--detach', resolve(dir), pull.headSha], NETWORK_GIT_TIMEOUT_MS);
        return;
      }
      const branch = options.branch;
      if (!branch) throw new Error('A branch name is required for a writable pull request worktree');
      await git(['check-ref-format', '--branch', branch]);
      const currentHead = await git(['symbolic-ref', '--quiet', '--short', 'HEAD']).catch(() => '');
      if (currentHead === branch) {
        await git(['checkout', '--quiet', '--detach', 'HEAD']);
      }
      await git(['worktree', 'add', '--force', '-B', branch, resolve(dir), pull.headSha], NETWORK_GIT_TIMEOUT_MS);
    } finally {
      await git(['update-ref', '-d', headRef]).catch(() => undefined);
    }
  }

  /**
   * Gives a run its own worktree on `branch`: clones the repository on first use if needed.
   * For write runs, attaches the existing branch if an earlier run made it, otherwise creates a new
   * branch from the remote's current default branch. For read-only runs (e.g. planner, reviewer),
   * creates a detached worktree at the existing branch or latest remote default branch so it never
   * creates stale agent branches or blocks concurrent worktrees.
   */
  async addWorktree(repo: string, dir: string, branch: string, options: { readOnly?: boolean } = {}): Promise<void> {
    await this.clone(repo);
    const git = (args: string[], timeoutMs = DEFAULT_GIT_TIMEOUT_MS) => this.git(repo, args, timeoutMs);
    await git(['check-ref-format', '--branch', branch]);
    const exists = await git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(
      () => true,
      () => false,
    );
    if (options.readOnly) {
      if (exists) {
        await git(['worktree', 'add', '--detach', resolve(dir), `refs/heads/${branch}`], NETWORK_GIT_TIMEOUT_MS);
        return;
      }
      const base = await git(['symbolic-ref', '--short', 'HEAD']);
      await git(['fetch', '--quiet', this.remoteOf(repo), base], NETWORK_GIT_TIMEOUT_MS);
      await git(['worktree', 'add', '--detach', resolve(dir), 'FETCH_HEAD'], NETWORK_GIT_TIMEOUT_MS);
      return;
    }
    if (exists) {
      await git(['worktree', 'add', resolve(dir), branch], NETWORK_GIT_TIMEOUT_MS);
      return;
    }
    const base = await git(['symbolic-ref', '--short', 'HEAD']);
    await git(['fetch', '--quiet', this.remoteOf(repo), base], NETWORK_GIT_TIMEOUT_MS);
    await git(['worktree', 'add', '-b', branch, resolve(dir), 'FETCH_HEAD'], NETWORK_GIT_TIMEOUT_MS);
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

  /**
   * Stages and commits edits in a managed host worktree from Trimtab's trusted process so sandboxed
   * runtimes (such as Codex `workspace-write`, which keeps `.git` read-only) never need direct write
   * access to repository metadata or hooks. Nothing leaves the machine until `git.push` runs.
   */
  async commitWorktree(
    workDir: string,
    options: { message: string; author: { name: string; email: string }; paths?: readonly string[] },
  ): Promise<WorktreeCommitResult> {
    const message = options.message.trim();
    if (!message) throw new Error('Commit message must not be empty');
    const paths = options.paths?.map((item) => item.trim()).filter(Boolean) ?? [];
    for (const item of paths) {
      if (item.includes('\0') || isAbsolute(item) || /^[a-zA-Z]:/.test(item) || item.startsWith('/') || item.startsWith('\\')) {
        throw new Error(`Path "${item}" must be relative to the workspace`);
      }
      const segments = item.split(/[\\/]+/);
      if (segments.some((segment) => segment === '..' || segment.toLowerCase() === '.git')) {
        throw new Error(`Path "${item}" is not allowed`);
      }
    }
    const env = {
      GIT_AUTHOR_NAME: options.author.name,
      GIT_AUTHOR_EMAIL: options.author.email,
      GIT_COMMITTER_NAME: options.author.name,
      GIT_COMMITTER_EMAIL: options.author.email,
    };
    const cwd = resolve(workDir);
    if (paths.length > 0) {
      await this.#localGit(cwd, ['add', '--', ...paths], env);
    } else {
      await this.#localGit(cwd, ['add', '-A'], env);
    }
    const staged = (await this.#localGit(cwd, ['diff', '--cached', '--name-only'], env)).split(/\r?\n/).filter(Boolean);
    if (staged.length === 0) {
      throw new Error('Nothing to commit. Edit files in your workspace before calling git_commit.');
    }
    await this.#localGit(cwd, ['commit', '--quiet', '--no-verify', '-m', message], env);
    const commit = await this.#localGit(cwd, ['rev-parse', 'HEAD'], env);
    const filesChanged = staged.length;
    return {
      commit,
      filesChanged,
      summary: `Committed ${commit.slice(0, 7)} (${filesChanged} ${filesChanged === 1 ? 'file' : 'files'})`,
    };
  }

  /** Runs local-only git in an untrusted worktree: no credentials, no hooks, no LFS smudge/clean. */
  async #localGit(cwd: string, args: string[], extraEnv: Record<string, string> = {}): Promise<string> {
    const env = {
      ...safeGitEnv(process.env),
      ...extraEnv,
      GIT_TERMINAL_PROMPT: '0',
      GIT_LFS_SKIP_SMUDGE: '1',
    };
    const safeArgs = [
      '-c', 'core.hooksPath=/dev/null',
      '-c', 'filter.lfs.process=',
      '-c', 'filter.lfs.clean=',
      '-c', 'filter.lfs.smudge=',
      '-c', 'filter.lfs.required=false',
      ...args,
    ];
    try {
      const { stdout } = await run('git', safeArgs, { cwd, env, timeout: DEFAULT_GIT_TIMEOUT_MS, maxBuffer: GIT_MAX_BUFFER });
      return stdout.trim();
    } catch (error) {
      const err = error as { stderr?: string; killed?: boolean };
      const stderr = err.stderr?.trim();
      const timedOut = err.killed ? `timed out after ${Math.round(DEFAULT_GIT_TIMEOUT_MS / 1000)}s` : '';
      const detail = [timedOut, stderr].filter(Boolean).join(': ');
      throw new Error(`git ${args[0]} failed${detail ? `: ${detail}` : ''}`, { cause: error });
    }
  }

  /** Runs git with the token in a header, passed through the environment: never in arguments, URLs or the clone's config. */
  async #git(cwd: string, args: string[], timeoutMs = DEFAULT_GIT_TIMEOUT_MS): Promise<string> {
    const basic = Buffer.from(`x-access-token:${this.#settings.token}`).toString('base64');
    const env = {
      ...safeGitEnv(process.env),
      GIT_TERMINAL_PROMPT: '0',
      // Code agents don't need multi-gigabyte binary LFS assets downloaded during clone/worktree checkout.
      GIT_LFS_SKIP_SMUDGE: '1',
      GIT_CONFIG_COUNT: '2',
      GIT_CONFIG_KEY_0: 'http.extraHeader',
      GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}`,
      // Only the token above: no credentials of whoever runs the server.
      GIT_CONFIG_KEY_1: 'credential.helper',
      GIT_CONFIG_VALUE_1: '',
    };
    try {
      const { stdout } = await run('git', args, { cwd, env, timeout: timeoutMs, maxBuffer: GIT_MAX_BUFFER });
      return stdout.trim();
    } catch (error) {
      const err = error as { stderr?: string; killed?: boolean; signal?: string };
      const stderr = err.stderr?.trim();
      const timedOut = err.killed ? `timed out after ${Math.round(timeoutMs / 1000)}s` : '';
      const detail = [timedOut, stderr].filter(Boolean).join(': ');
      throw new Error(`git ${args[0]} failed${detail ? `: ${detail}` : ''}`, { cause: error });
    }
  }
}
