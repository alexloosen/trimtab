import { ACTION_MARKER, GithubApi, type GithubIssue } from '@trimtab/connectors';
import type { CaseService } from '../services/case-service.ts';
import type { MessageService } from '../services/message-service.ts';
import { GITHUB_INGRESS } from '../services/pull-request-service.ts';

export interface IssueWatcherOptions {
  repos: readonly string[];
  /** Optional GitHub label filter; empty syncs all open issues in the configured repos. */
  labels: readonly string[];
  pollMs: number;
  onError: (error: unknown) => void;
}

/**
 * Ingress for GitHub issues: polls configured repositories for open issues matching the optional
 * label filter, opens or reuses a case per issue (`externalRef = "<repo>#<number>"`), and syncs
 * issue comments into the case's conversation.
 */
export class IssueWatcher {
  readonly #api: GithubApi;
  readonly #cases: CaseService;
  readonly #messages: MessageService;
  readonly #options: IssueWatcherOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #polling: Promise<number> | undefined;

  constructor(api: GithubApi, cases: CaseService, messages: MessageService, options: IssueWatcherOptions) {
    this.#api = api;
    this.#cases = cases;
    this.#messages = messages;
    this.#options = options;
  }

  /** Syncs open issues and their comments across every configured repository. Returns new items recorded. */
  async pollOnce(): Promise<number> {
    let recorded = 0;
    for (const repo of this.#options.repos) {
      // One unreachable repository shouldn't block syncing the others.
      try {
        const issues = await this.#api.listOpenIssues(repo, this.#options.labels);
        for (const issue of issues) {
          recorded += await this.#syncIssue(repo, issue);
        }
      } catch (error) {
        this.#options.onError(error);
      }
    }
    return recorded;
  }

  async #syncIssue(repo: string, issue: GithubIssue): Promise<number> {
    let recorded = 0;
    const opened = await this.#cases.open({
      repository: repo,
      title: issue.title,
      source: 'github',
      externalRef: `${repo}#${issue.number}`,
      url: issue.html_url,
      description: issue.body?.trim() || null,
      authorName: issue.user?.login ?? null,
      briefMessageId: `github:${repo}#${issue.number}:issue`,
      briefSentAt: new Date(issue.created_at),
      openedBy: GITHUB_INGRESS,
    });
    if (opened.created) recorded += 1;

    const comments = await this.#api.listComments(repo, issue.number);
    for (const comment of comments) {
      const fromTrimtab = ACTION_MARKER.test(comment.body);
      const actionId = ACTION_MARKER.exec(comment.body)?.[1];
      const body = comment.body.replace(ACTION_MARKER, '').trim();
      const stored = await this.#messages.recordIssueComment(opened.case.id, {
        repo,
        issue: issue.number,
        commentId: comment.id,
        author: comment.user?.login ?? 'unknown',
        body,
        url: comment.html_url,
        occurredAt: new Date(comment.created_at),
        fromTrimtab,
        ...(actionId ? { actionId } : {}),
      });
      if (stored) recorded += 1;
    }
    return recorded;
  }

  /** Polls now and then every `pollMs`; a poll never overlaps the previous one. */
  start(): void {
    if (this.#timer) return;
    const run = () => {
      if (this.#polling) return;
      this.#polling = this.pollOnce()
        .catch((error: unknown) => {
          this.#options.onError(error);
          return 0;
        })
        .finally(() => {
          this.#polling = undefined;
        });
    };
    run();
    this.#timer = setInterval(run, this.#options.pollMs);
    this.#timer.unref();
  }

  async stop(): Promise<void> {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#polling;
  }
}
