/** The parts of GitHub's REST API Trimtab uses, typed as far as Trimtab reads them. */

export interface GithubPull {
  user?: { login: string } | null;
  /** GraphQL id, for what the REST API can't do. */
  node_id: string;
  number: number;
  html_url: string;
  state: 'open' | 'closed';
  title?: string;
  body?: string | null;
  merged: boolean;
  merged_at: string | null;
  closed_at: string | null;
  merged_by: { login: string } | null;
  draft?: boolean;
  mergeable?: boolean | null;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  /** How many commits it has; only in the answer for a single pull request. */
  commits?: number;
  head: { ref: string; sha: string };
  base: { ref: string };
}

export interface GithubPullFile {
  filename: string;
  status: string;
  additions: number;
  deletions: number;
  changes: number;
  patch?: string;
  previous_filename?: string;
}

export interface GithubPullCommit {
  sha: string;
  html_url?: string;
  commit: {
    message: string;
    author?: { name?: string; date?: string } | null;
  };
  author?: { login?: string } | null;
}

export interface GithubCheckRun {
  head_sha?: string;
  app?: { id: number } | null;
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
  output?: { title?: string | null; summary?: string | null } | null;
}

export interface GithubCommitStatus {
  id: number;
  context: string;
  state: string;
  description: string | null;
  target_url: string | null;
}

export interface GithubCombinedStatus {
  state: string;
  statuses: GithubCommitStatus[];
}

export interface GithubComment {
  id: number;
  html_url: string;
  body: string;
  user: { login: string } | null;
  created_at: string;
}

export interface GithubReviewComment extends GithubComment {
  path: string;
  line: number | null;
}

export interface GithubReview {
  commit_id?: string | null;
  id: number;
  html_url: string;
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED or PENDING. */
  state: string;
  body: string | null;
  user: { login: string } | null;
  submitted_at: string | null;
}

export interface GithubIssue {
  id: number;
  number: number;
  html_url: string;
  state: 'open' | 'closed';
  title: string;
  body: string | null;
  user: { login: string } | null;
  labels: { name?: string }[];
  created_at: string;
  updated_at: string;
  /** Present when GitHub's issues endpoint returns a pull request; excluded when syncing issues. */
  pull_request?: unknown;
}

export class GithubApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'GithubApiError';
    this.status = status;
  }
}

export interface GithubApiSettings {
  token: string;
  /** `https://api.github.com`, or a fake in tests. */
  baseUrl: string;
}

const PAGE_SIZE = 100;
/** A bound on paging, so a pull request with endless comments can't keep a poll busy forever. */
const MAX_PAGES = 10;

/** A minimal client over `fetch`. The token goes into the Authorization header and nowhere else. */
export class GithubApi {
  readonly #settings: GithubApiSettings;

  constructor(settings: GithubApiSettings) {
    this.#settings = settings;
  }

  /** Whether the token may push to the repository; throws if it can't see it at all. */
  async canPush(repo: string): Promise<boolean> {
    const found = await this.#request<{ permissions?: { push?: boolean } }>('GET', `/repos/${repo}`);
    return found.permissions?.push === true;
  }

  getPull(repo: string, number: number): Promise<GithubPull> {
    return this.#request('GET', `/repos/${repo}/pulls/${number}`);
  }

  /** Open pull requests from `head` (a branch of the same repository) into `base`. */
  findOpenPulls(repo: string, head: string, base: string): Promise<GithubPull[]> {
    const owner = repo.split('/')[0];
    const query = new URLSearchParams({ state: 'open', head: `${owner}:${head}`, base });
    return this.#request('GET', `/repos/${repo}/pulls?${query}`);
  }

  createPull(repo: string, pull: { title: string; body: string; head: string; base: string; draft: boolean }): Promise<GithubPull> {
    return this.#request('POST', `/repos/${repo}/pulls`, pull);
  }

  /** The REST API can't take a pull request out of draft; GraphQL can. */
  async markReadyForReview(pull: GithubPull): Promise<void> {
    const result = await this.#request<{ errors?: { message: string }[] }>(
      'POST',
      '/graphql',
      {
        query: 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }',
        variables: { id: pull.node_id },
      },
      this.#graphqlUrl(),
    );
    if (result.errors?.length) {
      throw new GithubApiError(200, `GitHub refused to mark #${pull.number} ready: ${result.errors.map((e) => e.message).join('; ')}`);
    }
  }

  mergePull(repo: string, number: number, method: string, sha: string): Promise<{ sha: string; merged: boolean }> {
    return this.#request('PUT', `/repos/${repo}/pulls/${number}/merge`, { merge_method: method, sha });
  }

  listOpenPulls(repo: string): Promise<GithubPull[]> {
    return this.#pages(`/repos/${repo}/pulls`, 'state=open');
  }

  async closePull(repo: string, number: number): Promise<void> {
    await this.#request('PATCH', `/repos/${repo}/pulls/${number}`, { state: 'closed' });
  }

  /** Resolves false if the comment is gone already. */
  async deleteComment(repo: string, commentId: number): Promise<boolean> {
    try {
      await this.#request('DELETE', `/repos/${repo}/issues/comments/${commentId}`);
      return true;
    } catch (error) {
      if (error instanceof GithubApiError && error.status === 404) return false;
      throw error;
    }
  }

  /** Branch names starting with the prefix, e.g. `agent/`. */
  async listBranches(repo: string, prefix: string): Promise<string[]> {
    const refs = await this.#request<{ ref: string }[]>('GET', `/repos/${repo}/git/matching-refs/heads/${prefix}`);
    return refs.map((ref) => ref.ref.slice('refs/heads/'.length));
  }

  async deleteBranch(repo: string, branch: string): Promise<void> {
    await this.#request('DELETE', `/repos/${repo}/git/refs/heads/${branch}`);
  }

  async currentLogin(): Promise<string> {
    const user = await this.#request<{ login: string }>('GET', '/user');
    return user.login;
  }

  /** The conversation comments of a pull request (GitHub files them under the issue). */
  listComments(repo: string, number: number): Promise<GithubComment[]> {
    return this.#pages(`/repos/${repo}/issues/${number}/comments`);
  }

  createComment(repo: string, number: number, body: string): Promise<GithubComment> {
    return this.#request('POST', `/repos/${repo}/issues/${number}/comments`, { body });
  }

  /** Comments on lines of the diff, written as part of reviews. */
  listReviewComments(repo: string, number: number): Promise<GithubReviewComment[]> {
    return this.#pages(`/repos/${repo}/pulls/${number}/comments`);
  }

  listReviews(repo: string, number: number): Promise<GithubReview[]> {
    return this.#pages(`/repos/${repo}/pulls/${number}/reviews`);
  }

  listPullFiles(repo: string, number: number): Promise<GithubPullFile[]> {
    return this.#pages(`/repos/${repo}/pulls/${number}/files`);
  }

  listPullCommits(repo: string, number: number): Promise<GithubPullCommit[]> {
    return this.#pages(`/repos/${repo}/pulls/${number}/commits`);
  }

  async listCheckRuns(repo: string, ref: string): Promise<GithubCheckRun[]> {
    const result = await this.#request<{ total_count?: number; check_runs?: GithubCheckRun[] }>('GET', `/repos/${repo}/commits/${encodeURIComponent(ref)}/check-runs?per_page=100`);
    if ((result.total_count ?? 0) > (result.check_runs?.length ?? 0)) throw new Error('GitHub returned incomplete check evidence.');
    return result.check_runs ?? [];
  }

  getCombinedStatus(repo: string, ref: string): Promise<GithubCombinedStatus> {
    return this.#request('GET', `/repos/${repo}/commits/${encodeURIComponent(ref)}/status`);
  }

  createReview(repo: string, number: number, review: { commit_id?: string; event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'; body: string }): Promise<GithubReview> {
    return this.#request('POST', `/repos/${repo}/pulls/${number}/reviews`, review);
  }

  /** Open issues in the repository (excluding pull requests), optionally filtered by labels. */
  async listOpenIssues(repo: string, labels: readonly string[] = []): Promise<GithubIssue[]> {
    const params = new URLSearchParams({ state: 'open' });
    if (labels.length > 0) params.set('labels', labels.join(','));
    const items = await this.#pages<GithubIssue>(`/repos/${repo}/issues`, params.toString());
    return items.filter((item) => item.pull_request === undefined);
  }

  getIssue(repo: string, number: number): Promise<GithubIssue> {
    return this.#request('GET', `/repos/${repo}/issues/${number}`);
  }

  closeIssue(repo: string, number: number): Promise<GithubIssue> {
    return this.#request('PATCH', `/repos/${repo}/issues/${number}`, { state: 'closed' });
  }

  reopenIssue(repo: string, number: number): Promise<GithubIssue> {
    return this.#request('PATCH', `/repos/${repo}/issues/${number}`, { state: 'open' });
  }

  async #pages<T>(path: string, query = ''): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const items = await this.#request<T[]>('GET', `${path}?${query ? `${query}&` : ''}per_page=${PAGE_SIZE}&page=${page}`);
      all.push(...items);
      if (items.length < PAGE_SIZE) break;
    }
    return all;
  }

  /** github.com serves GraphQL next to REST; GitHub Enterprise at /api/graphql instead of /api/v3. */
  #graphqlUrl(): string {
    const { baseUrl } = this.#settings;
    return baseUrl.endsWith('/api/v3') ? baseUrl.slice(0, -'/v3'.length) : baseUrl;
  }

  async #request<T>(method: string, path: string, body?: unknown, baseUrl = this.#settings.baseUrl): Promise<T> {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${this.#settings.token}`,
        'user-agent': 'trimtab',
        'x-github-api-version': '2022-11-28',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await response.text();
    if (!response.ok) {
      let message = text;
      try {
        message = (JSON.parse(text) as { message?: string }).message ?? text;
      } catch {
        // Not JSON: keep the raw text.
      }
      throw new GithubApiError(response.status, `GitHub answered ${response.status} to ${method} ${path.split('?')[0]}: ${message}`);
    }
    return (text ? JSON.parse(text) : null) as T;
  }
}
