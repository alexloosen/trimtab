import {
  caseReference,
  commitsIn,
  EXECUTOR,
  WORKFLOW_WRITE,
  externalLinkLabel,
  githubBranchUrl,
  githubCommitUrl,
  githubCompareUrl,
  githubRepoUrl,
  shortSha,
  undoneTypeOf,
  type Action,
  type ExecutionMode,
  type OutboxEntry,
  type JsonObject,
  type PullRequest,
} from '@trimtab/core';
import type { Connector, ConnectorCatalog, ConnectorResult, ExecutionContext, OpenedPullRequest } from '@trimtab/connectors';
import {
  claimNextAction,
  expireWorkflowApprovals,
  settleWorkflowWrite,
  completeAction,
  dueFollowups,
  recordFollowup,
  operationalMetrics,
  failAction,
  getAction,
  getCase,
  listMessages,
  listOutbox,
  recordAutomatedPullRequestReview,
  recordOutboxEntry,
  recordOutgoingMessage,
  syncOpenPullRequestsForPush,
  trackPullRequest,
  upsertCaseArtifact,
  type Pool,
} from '@trimtab/db';

export interface ExecutionOptions {
  /** How often to look for approved actions, on top of being kicked after every approval. */
  pollMs: number;
  /** An execution that started this long ago without finishing is assumed crashed and retried. */
  staleAfterSeconds: number;
  /** Where to report unexpected errors of the background loop. */
  onError: (error: unknown) => void;
}

export const DEFAULT_EXECUTION_OPTIONS: ExecutionOptions = {
  pollMs: 2000,
  staleAfterSeconds: 300,
  onError: (error) => console.error('Executor error:', error),
};

/**
 * Carries out approved actions through their connectors (ADR 0006): approved → executing →
 * executed | failed, each step audited. Only interrupted simulations are retried automatically.
 */
/** What other services hear about from execution. */
export interface ExecutionHooks {
  checkDelivery?: (action: Action) => Promise<void>;
  retryNotice?: (action: Action, recipient: string) => Promise<boolean>;
  requiredRealActions?: readonly string[];
  beforeMerge?: (action: Action) => Promise<void>;
  /** An action opened a pull request that is new to Trimtab, e.g. to tell people it waits for review. */
  pullRequestTracked?: (action: Action, pullRequest: OpenedPullRequest) => void;
  /** An automated `pr.review` action recorded a structured verdict on a tracked pull request. */
  pullRequestReviewed?: (action: Action, pullRequest: PullRequest) => void;
  /** An automated `plan.review` action recorded a structured verdict on a queued implementation plan. */
  planReviewed?: (action: Action) => void;
}

export class ExecutionService {
  readonly #pool: Pool;
  readonly #catalog: ConnectorCatalog;
  readonly #options: ExecutionOptions;
  readonly #hooks: ExecutionHooks;
  readonly #modes = new Map<string, ExecutionMode>();
  readonly #held: string[];
  #timer: ReturnType<typeof setInterval> | undefined;
  #draining: Promise<void> | undefined;
  #kickedWhileDraining = false;

  constructor(pool: Pool, catalog: ConnectorCatalog, options: ExecutionOptions = DEFAULT_EXECUTION_OPTIONS, hooks: ExecutionHooks = {}) {
    this.#pool = pool;
    this.#catalog = catalog;
    this.#options = options;
    this.#hooks = hooks;
    const required = new Set(hooks.requiredRealActions);
    for (const { type } of catalog.specs()) {
      const original = undoneTypeOf(type) ?? type;
      const internal = ['plan.propose', 'plan.review', 'policy.change'].includes(original);
      const strict = required.has(type) || required.has(original);
      this.#modes.set(type, internal ? 'internal' : !catalog.simulated(type) ? 'real' : strict ? 'unavailable' : 'simulated');
    }
    const candidates = new Set([...required, ...this.#modes.keys()]);
    this.#held = [...candidates].filter(type => this.modeFor(type) === 'unavailable');
  }

  metrics() {
    return operationalMetrics(this.#pool);
  }

  modeFor(type: string): ExecutionMode {
    return this.#modes.get(type) ?? 'unavailable';
  }

  heldTypes(): readonly string[] {
    return this.#held;
  }

  /** Executes the next due action, if any. Returns it in its final state. */
  async runOnce(): Promise<Action | null> {
    await expireWorkflowApprovals(this.#pool);
    const simulated = [...this.#modes].filter(([, mode]) => mode === 'simulated').map(([type]) => type);
    const claim = await claimNextAction(this.#pool, this.#options.staleAfterSeconds, this.#held, simulated);
    if (!claim) return null;
    const { action, reconcile } = claim;
    const mode = this.modeFor(action.type);
    let result: ConnectorResult | null | undefined;
    try {
      if (!reconcile) await this.#hooks.checkDelivery?.(action);
      if (!reconcile && action.type === 'pr.merge') await this.#hooks.beforeMerge?.(action);
      if (mode === 'unavailable') throw new Error('Connector unavailable for ' + action.type);
      const connector = this.#catalog.connectorFor(action.type);
      const context = await this.#contextFor(action, connector.id);
      result = reconcile ? await connector.reconcile?.(action, context)
        : undoneTypeOf(action.type) === null ? await connector.execute(action, context) : await this.#compensate(connector, action, context);
      if (!result) throw new Error('Unknown outcome. Reconcile effect ' + action.id + ' with the provider before proposing any replacement.');
    } catch (error) {
      if (action.type === WORKFLOW_WRITE) return settleWorkflowWrite(this.#pool, action.id);
      return failAction(this.#pool, action.id, error instanceof Error ? error.message : String(error));
    }

    // The effect has succeeded. If this commit fails, keep the claim for read-only reconciliation.
    if (action.type === WORKFLOW_WRITE) return settleWorkflowWrite(this.#pool, action.id);
    const completed = await completeAction(this.#pool, action.id, result, mode === 'real' && result.simulated ? 'simulated' : mode);
    try {
      await this.#recordArtifacts(completed, result);
    } catch (error) {
      await recordFollowup(this.#pool, completed, { kind: 'artifacts', recipient: '' }, 'failed');
      this.#options.onError(error);
    }
    if (completed.type === 'plan.review') this.#hooks.planReviewed?.(completed);
    return completed;
  }

  /** The installation owner runs this independently of external effects. */
  async retryFollowups(): Promise<void> {
    for (const task of await dueFollowups(this.#pool)) {
      const action = await getAction(this.#pool, task.id);
      if (action.revision !== task.revision) {
        await recordFollowup(this.#pool, { ...action, revision: task.revision }, task, 'obsolete');
        continue;
      }
      let recovered = false;
      try {
        if (task.kind === 'artifacts' && action.execution?.result) {
          await this.#recordArtifacts(action, action.execution.result);
          recovered = true;
        } else if (task.kind === 'approval_mail' && this.#hooks.retryNotice) {
          recovered = await this.#hooks.retryNotice(action, task.recipient);
        }
      } catch (error) {
        await recordFollowup(this.#pool, action, task, 'failed');
        this.#options.onError(error);
        continue;
      }
      await recordFollowup(this.#pool, action, task, recovered ? 'recovered' : 'obsolete');
    }
  }

  /** Records structured Git and external ticket artifacts produced by an executed action. */
  async #recordArtifacts(action: Action, result: JsonObject): Promise<void> {
    const repo = typeof action.target.repo === 'string' ? action.target.repo : typeof result.repo === 'string' ? result.repo : null;
    const resultUrl = typeof result.url === 'string' && /^https?:\/\//.test(result.url) ? result.url : null;

    if (repo && /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      await upsertCaseArtifact(this.#pool, {
        caseId: action.caseId,
        kind: 'repo',
        label: repo,
        url: githubRepoUrl(repo),
        meta: { repo },
        source: action.type,
        actionId: action.id,
      });
    }

    if (action.type === 'git.push' && repo && typeof action.target.branch === 'string') {
      await upsertCaseArtifact(this.#pool, {
        caseId: action.caseId,
        kind: 'branch',
        label: action.target.branch,
        url: githubBranchUrl(repo, action.target.branch),
        meta: { repo, branch: action.target.branch },
        source: action.type,
        actionId: action.id,
      });
    }

    if (action.type === 'pr.open' && repo && typeof result.number === 'number') {
      const head = typeof action.target.head === 'string' ? action.target.head : null;
      const base = typeof action.target.base === 'string' ? action.target.base : null;
      if (head) {
        await upsertCaseArtifact(this.#pool, {
          caseId: action.caseId,
          kind: 'branch',
          label: head,
          url: githubBranchUrl(repo, head),
          meta: {
            repo,
            branch: head,
            ...(base ? { base, compareUrl: githubCompareUrl(repo, base, head) } : {}),
          },
          source: action.type,
          actionId: action.id,
        });
      }
      await upsertCaseArtifact(this.#pool, {
        caseId: action.caseId,
        kind: 'pull_request',
        label: `${repo}#${result.number}`,
        url: resultUrl,
        meta: { repo, number: result.number, state: 'open', ...(head ? { head } : {}), ...(base ? { base } : {}) },
        source: action.type,
        actionId: action.id,
      });
    }

    if (action.type === 'pr.merge' && repo && typeof action.target.pr === 'number') {
      await upsertCaseArtifact(this.#pool, {
        caseId: action.caseId,
        kind: 'pull_request',
        label: `${repo}#${action.target.pr}`,
        url: resultUrl,
        meta: { repo, number: action.target.pr, state: 'merged' },
        source: action.type,
        actionId: action.id,
      });
    }

    if ((action.type === 'pr.review' || action.type === 'pr.comment') && repo && typeof action.target.pr === 'number' && resultUrl) {
      await upsertCaseArtifact(this.#pool, {
        caseId: action.caseId,
        kind: 'review',
        label: `${repo}#${action.target.pr} ${action.type === 'pr.review' ? 'review' : 'comment'} by ${action.agentId}`,
        url: resultUrl,
        meta: {
          repo,
          number: action.target.pr,
          author: action.agentId,
          ...(typeof result.verdict === 'string' ? { verdict: result.verdict } : {}),
        },
        source: action.type,
        actionId: action.id,
      });
    }

    const commitRole = action.type === 'pr.merge' ? 'merge' : action.type === 'pr.merge.undo' ? 'revert' : 'push';
    for (const commit of commitsIn(result)) {
      await upsertCaseArtifact(this.#pool, {
        caseId: action.caseId,
        kind: 'commit',
        label: shortSha(commit.sha),
        url: commit.url ?? githubCommitUrl(commit.repo, commit.sha),
        meta: { repo: commit.repo, sha: commit.sha, subject: commit.subject, role: commitRole },
        source: action.type,
        actionId: action.id,
      });
    }

    // Auto-record external ticket / ClickUp URLs from ticket/clickup/issue actions or result.ticketUrl.
    const ticketUrl =
      (typeof result.ticketUrl === 'string' && /^https?:\/\//.test(result.ticketUrl) ? result.ticketUrl : null) ??
      ((action.type.startsWith('ticket.') || action.type.startsWith('clickup.') || action.type.startsWith('issue.')) ? resultUrl : null);
    if (ticketUrl) {
      const externalRef = typeof result.externalRef === 'string' ? result.externalRef : null;
      const info = externalLinkLabel(ticketUrl, externalRef);
      await upsertCaseArtifact(this.#pool, {
        caseId: action.caseId,
        kind: 'ticket',
        label: info.label,
        url: ticketUrl,
        meta: { provider: info.provider, ...(externalRef ? { externalRef } : {}) },
        source: action.type,
        actionId: action.id,
      });
    }
  }

  /** Carries out an undo action (ADR 0017): the connector undoes the original from what it recorded. */
  async #compensate(connector: Connector, undo: Action, context: ExecutionContext): Promise<ConnectorResult> {
    if (!connector.compensate) throw new Error(`${connector.id} can't undo ${undo.type}`);
    return connector.compensate(await getAction(this.#pool, String(undo.target.actionId)), context, undo);
  }

  /** What a connector may use: the case, its conversation, and places to record what it did. */
  async #contextFor(action: Action, connectorId: string): Promise<ExecutionContext> {
    const pool = this.#pool;
    const caseOfAction = await getCase(pool, action.caseId);
    return {
      case: {
        id: caseOfAction.id,
        reference: caseReference(caseOfAction.number),
        messages: () => listMessages(pool, caseOfAction.id),
      },
      recordInOutbox: (summary) => recordOutboxEntry(pool, action, connectorId, summary),
      recordSentMessage: (message) => recordOutgoingMessage(pool, caseOfAction.id, message, EXECUTOR),
      recordPullRequest: async (pullRequest) => {
        if (await trackPullRequest(pool, caseOfAction.id, action.id, pullRequest, EXECUTOR)) this.#hooks.pullRequestTracked?.(action, pullRequest);
      },
      recordPullRequestReview: async (review) => {
        const updated = await recordAutomatedPullRequestReview(pool, review, EXECUTOR);
        if (updated) this.#hooks.pullRequestReviewed?.(action, updated);
      },
      recordPullRequestPush: async ({ repo, branch, headSha }) => {
        await syncOpenPullRequestsForPush(pool, caseOfAction.id, repo, branch, headSha, EXECUTOR);
      },
    };
  }

  /** Executes due actions until none is left. Returns how many it executed. */
  async drain(): Promise<number> {
    let count = 0;
    while (await this.runOnce()) count += 1;
    return count;
  }

  /** Starts the background loop: a poll every `pollMs`, plus a run whenever kick() is called. */
  start(): void {
    if (this.#timer) return;
    this.#timer = setInterval(() => this.kick(), this.#options.pollMs);
    this.kick();
  }

  /** Asks the background loop to run now. Does nothing unless start() was called. */
  kick(): void {
    if (!this.#timer) return;
    if (this.#draining) {
      this.#kickedWhileDraining = true;
      return;
    }
    this.#draining = (async () => {
      try {
        do {
          this.#kickedWhileDraining = false;
          await this.retryFollowups();
          await this.drain();
        } while (this.#kickedWhileDraining);
      } catch (error) {
        this.#options.onError(error);
      } finally {
        this.#draining = undefined;
      }
    })();
  }

  /** Stops the loop and waits for a run in progress to finish. */
  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#draining;
  }

  /** What the simulated outbox connector has done, newest first. */
  outbox(): Promise<OutboxEntry[]> {
    return listOutbox(this.#pool);
  }
}
