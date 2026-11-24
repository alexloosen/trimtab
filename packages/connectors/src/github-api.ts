/** The parts of GitHub's REST API Trimtab uses, typed as far as Trimtab reads them. */

export interface GithubPull {
  number: number;
  html_url: string;
  state: 'open' | 'closed';
  merged: boolean;
  merged_at: string | null;
  closed_at: string | null;
  merged_by: { login: string } | null;
  draft?: boolean;
  head: { ref: string; sha: string };
  base: { ref: string };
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
  id: number;
  html_url: string;
  /** APPROVED, CHANGES_REQUESTED, COMMENTED, DISMISSED or PENDING. */
  state: string;
  body: string | null;
  user: { login: string } | null;
  submitted_at: string | null;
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

  mergePull(repo: string, number: number, method: string): Promise<{ sha: string; merged: boolean }> {
    return this.#request('PUT', `/repos/${repo}/pulls/${number}/merge`, { merge_method: method });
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

  async #pages<T>(path: string): Promise<T[]> {
    const all: T[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const items = await this.#request<T[]>('GET', `${path}?per_page=${PAGE_SIZE}&page=${page}`);
      all.push(...items);
      if (items.length < PAGE_SIZE) break;
    }
    return all;
  }

  async #request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(`${this.#settings.baseUrl}${path}`, {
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
