import { createHmac } from 'node:crypto';
import {
  CLOSE_WEBHOOK, TRIAGE_CLOSE, WORKFLOW_WEBHOOK, WORKFLOW_WRITE, confirmedClosure, ticketSnapshot,
  type Action, type JsonObject, type JsonValue,
} from '@trimtab/core';
import type { ActionTypeSpec, Connector, ConnectorDescription, ConnectorResult, ExecutionContext, OpenedPullRequest, UndoMethod } from './connector.ts';

/** One action type an n8n workflow carries out (ADR 0024). */
export interface N8nActionType extends ActionTypeSpec {
  /** The webhook that carries it out: a full URL, or a path below the connector's base URL. */
  webhook: string;
  /** A webhook that undoes it, from what its execution returned; without one, it can't be undone. */
  undo?: string;
  /** What the undo webhook does, shown before a person asks for it; "Runs the n8n undo workflow" if absent. */
  undoHow?: string;
  /** Whether undoing puts things back as they were (the default), or is a counter-action that leaves a trace (ADR 0027). */
  undoRestores?: boolean;
}

export interface N8nSettings {
  /** The n8n instance, e.g. `http://localhost:5678`; webhooks and resume URLs must be on it. */
  baseUrl: string;
  /** Shared with the workflows, which check the signature of every call (`x-trimtab-signature`). */
  secret: string;
  /**
   * Sent as `x-trimtab-token` with every call, for n8n's own webhook authentication (Header Auth),
   * which can't check a signature. Optional; the signature is sent either way.
   */
  token?: string;
  types: readonly N8nActionType[];
  /** How long a webhook may take to answer. */
  timeoutMs?: number;
}

const SIGNATURE_HEADER = 'x-trimtab-signature';
const TOKEN_HEADER = 'x-trimtab-token';

/**
 * The pull request a workflow reports in its answer (`pullRequest: { repo, number, url, head, base,
 * draft? }`), or why it can't be tracked. The effect has happened by then, so a malformed report
 * doesn't fail the action; the result says what was wrong instead.
 */
export function pullRequestIn(value: JsonValue): OpenedPullRequest | string {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return 'pullRequest must be an object';
  const { repo, number, url, head, base, draft } = value;
  if (typeof repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return 'pullRequest.repo must be "owner/name"';
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1) return 'pullRequest.number must be a positive integer';
  if (typeof url !== 'string' || !/^https:\/\//.test(url)) return 'pullRequest.url must be an https address';
  if (typeof head !== 'string' || !head || typeof base !== 'string' || !base) return 'pullRequest.head and pullRequest.base must name branches';
  if (draft !== undefined && typeof draft !== 'boolean') return 'pullRequest.draft must be true or false';
  return { repo, number, url, head, base, ...(draft === undefined ? {} : { draft }) };
}

/** Checks an n8n instance's health endpoint without sending credentials or triggering workflows. */
export async function checkN8nHealth(baseUrl: string): Promise<string> {
  const base = new URL(baseUrl);
  const url = new URL('/healthz', base);
  const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`n8n at ${base.origin} answered ${response.status} on /healthz`);
  return `n8n at ${base.origin} is up`;
}

/** `sha256=<hex>` of the HMAC-SHA256 of the body with the shared secret, as GitHub signs webhooks. */
export function signN8nBody(secret: string, body: string): string {
  return `sha256=${createHmac('sha256', secret).update(body, 'utf8').digest('hex')}`;
}

/**
 * Carries out actions by calling n8n webhooks (ADR 0024): the workflow behind each type does the
 * work in the external system with credentials that stay in n8n. Every call is signed, and names the
 * action, whose id the workflow uses as idempotency key, since execution is at-least-once (ADR 0006).
 */
export class N8nConnector implements Connector {
  readonly id = 'n8n';
  readonly actionTypes: readonly ActionTypeSpec[];
  readonly undo: readonly UndoMethod[];
  readonly #settings: N8nSettings;
  readonly #base: URL;

  constructor(settings: N8nSettings) {
    this.#settings = settings;
    this.#base = new URL(settings.baseUrl);
    this.actionTypes = settings.types.map(({ type, description, target, payload, readOnly }) => ({
      type,
      description,
      target,
      payload,
      ...(readOnly === undefined ? {} : { readOnly }),
    }));
    this.undo = settings.types
      .filter((spec) => spec.undo)
      .map((spec) => ({ type: spec.type, how: spec.undoHow ?? 'Runs the n8n undo workflow', restores: spec.undoRestores ?? true }));
    for (const spec of settings.types) {
      this.#url(spec.webhook);
      if (spec.undo) this.#url(spec.undo);
    }
  }

  describe(): ConnectorDescription {
    const routes: Record<string, string> = {};
    for (const spec of this.#settings.types) {
      routes[spec.type] = this.#url(spec.webhook).pathname;
      if (spec.undo) routes[`${spec.type}.undo`] = this.#url(spec.undo).pathname;
    }
    return {
      name: 'n8n workflows',
      real: true,
      details: [
        { label: 'Instance', value: this.#base.origin },
        { label: 'Authentication', value: this.#settings.token ? 'Signed with the shared secret, plus a header token' : 'Signed with the shared secret' },
        { label: 'Timeout', value: `${Math.round((this.#settings.timeoutMs ?? 30_000) / 1000)} s per call` },
      ],
      routes,
    };
  }

  /** n8n's health endpoint, which answers without credentials; the webhooks are only called for actions. */
  async check(): Promise<string> {
    const url = new URL('/healthz', this.#base);
    const response = await fetch(url, { signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`n8n at ${this.#base.origin} answered ${response.status} on /healthz`);
    return `n8n at ${this.#base.origin} is up`;
  }

  get origin(): string {
    return this.#base.origin;
  }

  get guidedExecutor(): boolean {
    return !!this.#settings.token && this.#settings.types.some(spec => spec.type === WORKFLOW_WRITE &&
      spec.webhook === WORKFLOW_WEBHOOK && !spec.undo && !spec.readOnly);
  }

  get ticketClosure(): boolean {
    return !!this.#settings.token && this.#settings.types.some(spec => spec.type === TRIAGE_CLOSE &&
      spec.webhook === CLOSE_WEBHOOK && !spec.readOnly && !spec.undo);
  }

  /** This dedicated route has a separate read branch. Never probe arbitrary write webhooks. */
  async observeTicket(taskId: string) {
    if (!this.ticketClosure) throw new Error('The ClickUp closure workflow is unavailable.');
    const result = await this.#send(this.#url(CLOSE_WEBHOOK), { event: 'observe', type: TRIAGE_CLOSE, target: { taskId } });
    const snapshot = ticketSnapshot(result);
    if (!snapshot || snapshot.taskId !== taskId) throw new Error('Could not confirm the linked ClickUp ticket.');
    return snapshot;
  }

  async reconcile(action: Action): Promise<ConnectorResult | null> {
    if (action.type !== TRIAGE_CLOSE || !this.ticketClosure) return null;
    const snapshot = await this.observeTicket(String(action.target.taskId));
    if (!confirmedClosure(action, { ...snapshot })) return null;
    return { ...snapshot, summary: 'Confirmed ClickUp closure by reading the ticket.' };
  }

  /** Whether a URL points at this n8n instance, e.g. a workflow's resume URL. */
  owns(url: string): boolean {
    try {
      const parsed = new URL(url);
      return parsed.origin === this.#base.origin;
    } catch {
      return false;
    }
  }

  async execute(action: Action, context: ExecutionContext): Promise<ConnectorResult> {
    if (action.type === WORKFLOW_WRITE && (!this.guidedExecutor || action.payload.executorOrigin !== this.origin ||
        Date.parse(String(action.payload.expiresAt)) <= Date.now())) {
      throw new Error('The guided write expired or its tested executor changed.');
    }
    const spec = this.#spec(action.type);
    if (action.type === TRIAGE_CLOSE) {
      const current = await this.observeTicket(String(action.target.taskId));
      if (current.version !== action.target.version || current.listId !== action.target.listId ||
          current.requestRevision !== action.target.requestRevision || current.closeStatus !== action.target.closeStatus) {
        throw new Error('ClickUp changed after review. Check the current ticket.');
      }
      if (current.terminal) {
        if (!confirmedClosure(action, { ...current })) throw new Error('The terminal status changed.');
        return { ...current, summary: 'ClickUp was already closed.' };
      }
    }
    const result = await this.#call(spec.webhook, {
      event: 'execute',
      actionId: action.id,
      type: action.type,
      target: action.target,
      payload: action.payload,
      // Who let it through and what they said: an approver's comment can answer what the agent
      // asked, and the workflow can carry that answer along with the action.
      decision: action.decision ? { by: `${action.decision.by.type}:${action.decision.by.id}`, comment: action.decision.comment } : null,
      case: this.#case(context),
    });
    if (action.type === TRIAGE_CLOSE) {
      if (result.simulated) return result;
      const receipt = await this.reconcile(action);
      if (!receipt) throw new Error('ClickUp closure unconfirmed. Check the ticket before retrying.');
      return receipt;
    }
    // A workflow that opened a pull request names it, so the case tracks it like one the GitHub
    // connector opened: linked to this action, with its reviews and merge once GitHub is watched.
    const commit = action.payload.commit;
    const pinned = typeof commit === 'string' && /^[a-f0-9]{40}$/.test(commit) && !result.simulated;
    if (action.type === 'github.pr.revise' && pinned && typeof action.target.repo === 'string' &&
        typeof action.target.branch === 'string') {
      await context.recordPullRequestPush?.({ repo: action.target.repo, branch: action.target.branch, headSha: commit });
    }
    if (result.pullRequest === undefined) return result;
    const pull = pullRequestIn(result.pullRequest);
    if (typeof pull === 'string') return { ...result, pullRequestNotTracked: pull };
    const published = action.type === 'github.pr.publish' && action.target.repo === pull.repo && action.target.branch === pull.head;
    await context.recordPullRequest(published && pinned ? { ...pull, headSha: commit } : pull);
    return result;
  }

  async compensate(original: Action, context: ExecutionContext, undo: Action): Promise<ConnectorResult> {
    const spec = this.#spec(original.type);
    if (!spec.undo) throw new Error(`n8n has no undo webhook for ${original.type}`);
    return this.#call(spec.undo, {
      event: 'undo',
      actionId: original.id,
      // The idempotency key of the undo itself: an undo that failed can be asked for again.
      undoActionId: undo.id,
      reason: undo.reason,
      type: original.type,
      target: original.target,
      payload: original.payload,
      result: original.execution?.result ?? null,
      case: this.#case(context),
    });
  }

  /** Sends a signed JSON body to a URL on this n8n instance, e.g. a workflow's resume URL. */
  async post(url: string, body: JsonObject): Promise<JsonObject> {
    if (!this.owns(url)) throw new Error(`${url} is not on the n8n instance ${this.#base.origin}`);
    return this.#send(new URL(url), body);
  }

  #spec(type: string): N8nActionType {
    const spec = this.#settings.types.find((candidate) => candidate.type === type);
    if (!spec) throw new Error(`n8n carries out no ${type}`);
    return spec;
  }

  #case(context: ExecutionContext): JsonObject {
    return { id: context.case.id, reference: context.case.reference };
  }

  #url(webhook: string): URL {
    const url = new URL(webhook, this.#base);
    if (url.origin !== this.#base.origin) throw new Error(`The webhook ${webhook} is not on the n8n instance ${this.#base.origin}`);
    return url;
  }

  async #call(webhook: string, body: JsonObject): Promise<ConnectorResult> {
    const answer = await this.#send(this.#url(webhook), body);
    const summary = typeof answer.summary === 'string' && answer.summary ? answer.summary : `n8n carried out ${String(body.type)}`;
    return { ...answer, summary };
  }

  async #send(url: URL, body: JsonObject): Promise<JsonObject> {
    const text = JSON.stringify(body);
    const response = await fetch(url, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'content-type': 'application/json',
        [SIGNATURE_HEADER]: signN8nBody(this.#settings.secret, text),
        ...(body.actionId ? { 'x-trimtab-action-id': String(body.actionId) } : {}),
        ...(body.event === 'execute' || body.event === 'undo'
          ? { 'idempotency-key': String(body.undoActionId ?? body.actionId) } : {}),
        ...(this.#settings.token ? { [TOKEN_HEADER]: this.#settings.token } : {}),
      },
      body: text,
      signal: AbortSignal.timeout(this.#settings.timeoutMs ?? 30_000),
    });
    const answer = await response.text();
    if (!response.ok) throw new Error(`n8n answered ${response.status} at ${url.pathname}: ${answer.slice(0, 500)}`);
    if (!answer.trim()) return {};
    try {
      const parsed: unknown = JSON.parse(answer);
      return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as JsonObject) : { answer: parsed as JsonObject[keyof JsonObject] };
    } catch {
      return { answer: answer.slice(0, 2000) };
    }
  }
}
