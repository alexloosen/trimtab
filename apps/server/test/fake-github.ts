import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';

/**
 * An in-memory stand-in for the few GitHub REST endpoints Trimtab uses (ADR 0013), so connector and
 * watcher tests need no network or real token. People's activity is added with the helper methods.
 */

interface FakePull {
  number: number;
  title: string;
  body: string;
  head: string;
  headSha?: string;
  base: string;
  draft: boolean;
  state: 'open' | 'closed';
  merged: boolean;
  merged_at: string | null;
  closed_at: string | null;
  merged_by: { login: string } | null;
}

interface FakeComment {
  id: number;
  body: string;
  user: { login: string };
  created_at: string;
  path?: string;
  line?: number;
}

interface FakeReview {
  commit_id?: string;
  id: number;
  state: string;
  body: string;
  user: { login: string };
  submitted_at: string;
}

interface FakeIssue {
  id: number;
  number: number;
  title: string;
  body: string;
  state: 'open' | 'closed';
  user: { login: string };
  labels: { name: string }[];
  created_at: string;
  updated_at: string;
}

export const FAKE_GITHUB_TOKEN = 'ghp_fake-test-token';

export class FakeGithub {
  readonly #app: FastifyInstance;
  readonly pulls = new Map<string, FakePull[]>();
  readonly issues = new Map<string, FakeIssue[]>();
  readonly comments = new Map<string, FakeComment[]>();
  readonly reviewComments = new Map<string, FakeComment[]>();
  readonly reviews = new Map<string, FakeReview[]>();
  readonly pullFiles = new Map<string, { filename: string; status: string; additions: number; deletions: number; changes: number; patch?: string }[]>();
  readonly pullCommits = new Map<string, { sha: string; commit: { message: string; author: { name: string; date: string } }; author: { login: string } }[]>();
  readonly checkRuns = new Map<string, { head_sha?: string; app?: { id: number }; id: number; name: string; status: string; conclusion: string | null; html_url: string | null; output?: { title?: string; summary?: string } }[]>();
  readonly commitStatuses = new Map<string, { id: number; context: string; state: string; description: string | null; target_url: string | null }[]>();
  rejectSelfReview = false;
  /** Every request as `METHOD path`, to check what Trimtab did. */
  readonly requests: string[] = [];
  #nextId = 1000;
  url = '';
  /**
   * Where the repositories are, `<gitRoot>/<owner>/<name>.git`: if set, merging really merges there,
   * as GitHub would, so reverting a merge can be tested. Otherwise a merge only changes the state.
   */
  gitRoot: string | null = null;

  constructor() {
    this.#app = Fastify();
    const app = this.#app;
    app.addHook('onRequest', async (request, reply) => {
      this.requests.push(`${request.method} ${request.url.split('?')[0]}`);
      if (request.headers.authorization !== `Bearer ${FAKE_GITHUB_TOKEN}`) return reply.code(401).send({ message: 'Bad credentials' });
    });

    type RepoParams = { owner: string; name: string };
    app.get('/user', async () => ({ login: 'trimtab-bot' }));
    type PullParams = RepoParams & { number: string };

    app.get<{ Params: RepoParams; Querystring: { head?: string; base?: string } }>('/repos/:owner/:name/pulls', async (request) => {
      const { owner, name } = request.params;
      const { head, base } = request.query;
      return this.#pullsOf(`${owner}/${name}`)
        .filter((pull) => pull.state === 'open' && (!head || `${owner}:${pull.head}` === head) && (!base || pull.base === base))
        .map((pull) => this.#view(`${owner}/${name}`, pull));
    });

    app.post<{ Params: RepoParams; Body: { title: string; body: string; head: string; base: string; draft: boolean } }>(
      '/repos/:owner/:name/pulls',
      async (request, reply) => {
        const repo = `${request.params.owner}/${request.params.name}`;
        const pulls = this.#pullsOf(repo);
        const pull: FakePull = {
          ...request.body,
          number: pulls.length + 1,
          state: 'open',
          merged: false,
          merged_at: null,
          closed_at: null,
          merged_by: null,
        };
        pulls.push(pull);
        return reply.code(201).send(this.#view(repo, pull));
      },
    );

    app.get<{ Params: PullParams }>('/repos/:owner/:name/pulls/:number', async (request, reply) => {
      const repo = `${request.params.owner}/${request.params.name}`;
      const pull = this.#pull(repo, Number(request.params.number));
      return pull ? this.#view(repo, pull) : reply.code(404).send({ message: 'Not Found' });
    });

    app.patch<{ Params: PullParams; Body: { state: 'closed' } }>('/repos/:owner/:name/pulls/:number', async (request, reply) => {
      const repo = `${request.params.owner}/${request.params.name}`;
      const pull = this.#pull(repo, Number(request.params.number));
      if (!pull) return reply.code(404).send({ message: 'Not Found' });
      Object.assign(pull, { state: request.body.state, closed_at: new Date().toISOString() });
      return this.#view(repo, pull);
    });

    app.delete<{ Params: { owner: string; name: string; id: string } }>('/repos/:owner/:name/issues/comments/:id', async (request, reply) => {
      for (const comments of this.comments.values()) {
        const index = comments.findIndex((comment) => comment.id === Number(request.params.id));
        if (index >= 0) {
          comments.splice(index, 1);
          return reply.code(204).send();
        }
      }
      return reply.code(404).send({ message: 'Not Found' });
    });

    app.put<{ Params: PullParams; Body: { merge_method: string; sha: string } }>('/repos/:owner/:name/pulls/:number/merge', async (request, reply) => {
      const pull = this.#pull(`${request.params.owner}/${request.params.name}`, Number(request.params.number));
      if (!pull) return reply.code(404).send({ message: 'Not Found' });
      if (request.body.sha !== (pull.headSha ?? 'a'.repeat(40))) return reply.code(409).send({ message: 'Head changed' });
      if (pull.state !== 'open' || pull.draft) return reply.code(405).send({ message: 'Pull Request is not mergeable' });
      const repo = `${request.params.owner}/${request.params.name}`;
      const sha = this.gitRoot ? this.#mergeInGit(repo, pull, request.body.merge_method) : 'f'.repeat(40);
      this.merge(repo, pull.number, 'trimtab-bot');
      return { sha, merged: true, message: `Merged with ${request.body.merge_method}` };
    });

    app.post<{ Body: { query: string; variables: { id: string } } }>('/graphql', async (request) => {
      const [repo, number] = request.body.variables.id.split('#');
      const pull = this.#pull(repo ?? '', Number(number));
      if (!request.body.query.includes('markPullRequestReadyForReview') || !pull) return { errors: [{ message: 'Could not resolve to a node' }] };
      pull.draft = false;
      return { data: { markPullRequestReadyForReview: { pullRequest: { isDraft: false } } } };
    });

    app.get<{ Params: PullParams }>('/repos/:owner/:name/issues/:number/comments', async (request) =>
      this.#page(this.#listOf(this.comments, request.params), request.query),
    );

    app.post<{ Params: PullParams; Body: { body: string } }>('/repos/:owner/:name/issues/:number/comments', async (request, reply) => {
      const repo = `${request.params.owner}/${request.params.name}`;
      const comment = this.comment(repo, Number(request.params.number), 'trimtab-bot', request.body.body);
      return reply.code(201).send(comment);
    });

    app.get<{ Params: PullParams }>('/repos/:owner/:name/pulls/:number/comments', async (request) =>
      this.#page(this.#listOf(this.reviewComments, request.params), request.query),
    );

    app.get<{ Params: PullParams }>('/repos/:owner/:name/pulls/:number/reviews', async (request) =>
      this.#page(this.#listOf(this.reviews, request.params), request.query),
    );

    app.get<{ Params: PullParams }>('/repos/:owner/:name/pulls/:number/files', async (request) => {
      const key = `${request.params.owner}/${request.params.name}#${request.params.number}`;
      return this.#page(this.pullFiles.get(key) ?? [], request.query);
    });

    app.get<{ Params: PullParams }>('/repos/:owner/:name/pulls/:number/commits', async (request) => {
      const key = `${request.params.owner}/${request.params.name}#${request.params.number}`;
      return this.#page(this.pullCommits.get(key) ?? [], request.query);
    });

    app.get<{ Params: RepoParams & { ref: string } }>('/repos/:owner/:name/commits/:ref/check-runs', async (request) => {
      const key = `${request.params.owner}/${request.params.name}@${request.params.ref}`;
      return { check_runs: this.checkRuns.get(key) ?? [] };
    });

    app.get<{ Params: RepoParams & { ref: string } }>('/repos/:owner/:name/commits/:ref/status', async (request) => {
      const key = `${request.params.owner}/${request.params.name}@${request.params.ref}`;
      const statuses = this.commitStatuses.get(key) ?? [];
      return { state: statuses.some((s) => s.state === 'failure') ? 'failure' : 'success', statuses };
    });

    app.post<{ Params: PullParams; Body: { event: string; body: string } }>('/repos/:owner/:name/pulls/:number/reviews', async (request, reply) => {
      const repo = `${request.params.owner}/${request.params.name}`;
      const number = Number(request.params.number);
      if (this.rejectSelfReview && request.body.event !== 'COMMENT') {
        return reply.code(422).send({ message: 'Can not request changes on your own pull request' });
      }
      const state = request.body.event === 'APPROVE' ? 'APPROVED' : request.body.event === 'REQUEST_CHANGES' ? 'CHANGES_REQUESTED' : 'COMMENTED';
      const created = { id: this.#nextId++, state, body: request.body.body, user: { login: 'trimtab-bot' }, submitted_at: new Date().toISOString() };
      this.#list(this.reviews, repo, number).push(created);
      return reply.code(200).send({ ...created, html_url: `https://github.com/${repo}/pull/${number}#pullrequestreview-${created.id}` });
    });

    app.get<{ Params: RepoParams; Querystring: { state?: string; labels?: string } }>('/repos/:owner/:name/issues', async (request) => {
      const repo = `${request.params.owner}/${request.params.name}`;
      const state = request.query.state ?? 'open';
      const requiredLabels = (request.query.labels ?? '')
        .split(',')
        .map((label) => label.trim())
        .filter(Boolean);
      const matchingIssues = this.#issuesOf(repo)
        .filter((item) => (state === 'all' || item.state === state) && requiredLabels.every((label) => item.labels.some((l) => l.name === label)))
        .map((item) => this.#issueView(repo, item));
      // Mirror GitHub's REST API, which also includes pull requests in /issues responses.
      const matchingPulls =
        requiredLabels.length === 0
          ? this.#pullsOf(repo)
              .filter((pull) => state === 'all' || pull.state === state)
              .map((pull) => ({
                id: 900_000 + pull.number,
                number: pull.number,
                title: pull.title,
                body: pull.body,
                state: pull.state,
                html_url: `https://github.com/${repo}/pull/${pull.number}`,
                user: { login: 'trimtab-bot' },
                labels: [],
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
                pull_request: { url: `https://api.github.com/repos/${repo}/pulls/${pull.number}` },
              }))
          : [];
      return this.#page([...matchingIssues, ...matchingPulls], request.query);
    });

    app.get<{ Params: PullParams }>('/repos/:owner/:name/issues/:number', async (request, reply) => {
      const repo = `${request.params.owner}/${request.params.name}`;
      const item = this.#issue(repo, Number(request.params.number));
      return item ? this.#issueView(repo, item) : reply.code(404).send({ message: 'Not Found' });
    });

    app.patch<{ Params: PullParams; Body: { state?: 'open' | 'closed' } }>('/repos/:owner/:name/issues/:number', async (request, reply) => {
      const repo = `${request.params.owner}/${request.params.name}`;
      const item = this.#issue(repo, Number(request.params.number));
      if (!item) return reply.code(404).send({ message: 'Not Found' });
      if (request.body.state) item.state = request.body.state;
      item.updated_at = new Date().toISOString();
      return this.#issueView(repo, item);
    });
  }

  async start(): Promise<void> {
    this.url = await this.#app.listen({ host: '127.0.0.1', port: 0 });
  }

  async stop(): Promise<void> {
    await this.#app.close();
  }

  /** A person comments on the pull request's conversation. */
  comment(repo: string, number: number, login: string, body: string): FakeComment & { html_url: string } {
    const id = this.#nextId++;
    const comment = { id, body, user: { login }, created_at: new Date().toISOString(),
      html_url: `https://github.com/${repo}/pull/${number}#issuecomment-${id}` };
    this.#list(this.comments, repo, number).push(comment);
    return comment;
  }

  lineComment(repo: string, number: number, login: string, path: string, line: number, body: string): void {
    this.#list(this.reviewComments, repo, number).push({ id: this.#nextId++, body, user: { login }, created_at: new Date().toISOString(), path, line });
  }

  review(repo: string, number: number, login: string, state: string, body: string): void {
    this.#list(this.reviews, repo, number).push({ id: this.#nextId++, state, body, user: { login }, submitted_at: new Date().toISOString() });
  }

  merge(repo: string, number: number, login: string): void {
    const pull = this.#pull(repo, number)!;
    Object.assign(pull, { state: 'closed', merged: true, merged_at: new Date().toISOString(), closed_at: new Date().toISOString(), merged_by: { login } });
  }

  /** Creates a GitHub issue in the fake repository. */
  openIssue(repo: string, login: string, title: string, body = '', labels: readonly string[] = []): FakeIssue {
    const list = this.#issuesOf(repo);
    const now = new Date().toISOString();
    const created: FakeIssue = {
      id: this.#nextId++,
      number: 100 + list.length + 1,
      title,
      body,
      state: 'open',
      user: { login },
      labels: labels.map((name) => ({ name })),
      created_at: now,
      updated_at: now,
    };
    list.push(created);
    return created;
  }

  #issuesOf(repo: string): FakeIssue[] {
    if (!this.issues.has(repo)) this.issues.set(repo, []);
    return this.issues.get(repo)!;
  }

  #issue(repo: string, number: number): FakeIssue | undefined {
    return this.#issuesOf(repo).find((item) => item.number === number);
  }

  #issueView(repo: string, item: FakeIssue) {
    return {
      ...item,
      html_url: `https://github.com/${repo}/issues/${item.number}`,
    };
  }

  #pullsOf(repo: string): FakePull[] {
    if (!this.pulls.has(repo)) this.pulls.set(repo, []);
    return this.pulls.get(repo)!;
  }

  #pull(repo: string, number: number): FakePull | undefined {
    return this.#pullsOf(repo).find((pull) => pull.number === number);
  }

  #view(repo: string, pull: FakePull) {
    const commits = this.gitRoot && !pull.merged ? Number(this.#git(repo, 'rev-list', '--count', `refs/heads/${pull.base}..refs/heads/${pull.head}`)) : 1;
    return {
      ...pull,
      user: { login: 'trimtab-bot' },
      node_id: `${repo}#${pull.number}`,
      html_url: `https://github.com/${repo}/pull/${pull.number}`,
      commits,
      head: { ref: pull.head, sha: pull.headSha ?? 'a'.repeat(40) },
      base: { ref: pull.base },
    };
  }

  #git(repo: string, ...args: string[]): string {
    const env = { ...process.env, GIT_AUTHOR_NAME: 'GitHub', GIT_AUTHOR_EMAIL: 'noreply@github.test', GIT_COMMITTER_NAME: 'GitHub', GIT_COMMITTER_EMAIL: 'noreply@github.test' };
    return execFileSync('git', args, { cwd: join(this.gitRoot ?? '', ...repo.split('/')) + '.git', encoding: 'utf8', env }).trim();
  }

  /** Merges head into base in the bare repository, as a merge commit or squashed into one. */
  #mergeInGit(repo: string, pull: FakePull, method: string): string {
    const base = this.#git(repo, 'rev-parse', `refs/heads/${pull.base}`);
    const head = this.#git(repo, 'rev-parse', `refs/heads/${pull.head}`);
    const tree = this.#git(repo, 'merge-tree', '--write-tree', base, head).split('\n')[0] ?? '';
    const parents = method === 'merge' ? ['-p', base, '-p', head] : ['-p', base];
    const sha = this.#git(repo, 'commit-tree', tree, ...parents, '-m', method === 'merge' ? `Merge pull request #${pull.number}` : `${pull.title} (#${pull.number})`);
    this.#git(repo, 'update-ref', `refs/heads/${pull.base}`, sha, base);
    return sha;
  }

  #list<T>(map: Map<string, T[]>, repo: string, number: number): T[] {
    const key = `${repo}#${number}`;
    if (!map.has(key)) map.set(key, []);
    return map.get(key)!;
  }

  #listOf<T extends { id: number }>(map: Map<string, T[]>, params: { owner: string; name: string; number: string }) {
    const repo = `${params.owner}/${params.name}`;
    return this.#list(map, repo, Number(params.number)).map((item) => ({ ...item, html_url: `https://github.com/${repo}/pull/${params.number}#${item.id}` }));
  }

  #page<T>(items: T[], query: unknown): T[] {
    const { page = '1', per_page = '30' } = query as { page?: string; per_page?: string };
    const size = Number(per_page);
    return items.slice((Number(page) - 1) * size, Number(page) * size);
  }
}
