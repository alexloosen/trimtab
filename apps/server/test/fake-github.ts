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
  id: number;
  state: string;
  body: string;
  user: { login: string };
  submitted_at: string;
}

export const FAKE_GITHUB_TOKEN = 'ghp_fake-test-token';

export class FakeGithub {
  readonly #app: FastifyInstance;
  readonly pulls = new Map<string, FakePull[]>();
  readonly comments = new Map<string, FakeComment[]>();
  readonly reviewComments = new Map<string, FakeComment[]>();
  readonly reviews = new Map<string, FakeReview[]>();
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

    app.put<{ Params: PullParams; Body: { merge_method: string } }>('/repos/:owner/:name/pulls/:number/merge', async (request, reply) => {
      const pull = this.#pull(`${request.params.owner}/${request.params.name}`, Number(request.params.number));
      if (!pull) return reply.code(404).send({ message: 'Not Found' });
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
  }

  async start(): Promise<void> {
    this.url = await this.#app.listen({ host: '127.0.0.1', port: 0 });
  }

  async stop(): Promise<void> {
    await this.#app.close();
  }

  /** A person comments on the pull request's conversation. */
  comment(repo: string, number: number, login: string, body: string): FakeComment & { html_url: string } {
    const comment = { id: this.#nextId++, body, user: { login }, created_at: new Date().toISOString() };
    this.#list(this.comments, repo, number).push(comment);
    return { ...comment, html_url: `https://github.com/${repo}/pull/${number}#issuecomment-${comment.id}` };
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
      node_id: `${repo}#${pull.number}`,
      html_url: `https://github.com/${repo}/pull/${pull.number}`,
      commits,
      head: { ref: pull.head, sha: 'a'.repeat(40) },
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
