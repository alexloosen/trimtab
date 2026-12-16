import type { AuthenticatedAgent } from './agent-service.ts';
import { PermissionError, type Action, type AuditEntry, type JsonObject } from '@trimtab/core';
import { finishCallback, getAction, moveAuditCursor, readAuditAfterCursor, reserveCallback, type Pool } from '@trimtab/db';

/** Where callbacks go: a tenant's n8n instance (ADR 0024). */
export interface CallbackSender {
  readonly guidedExecutor?: boolean;
  readonly origin?: string;
  /** Whether the URL belongs to it, so a proposal may name it. */
  owns(url: string): boolean;
  /** Sends the signed callback. */
  post(url: string, body: JsonObject): Promise<unknown>;
}

export interface CallbackOptions {
  sender: CallbackSender | null;
  pollMs: number;
  /** A callback that fails is reported here and not tried again; the workflow can still ask with the action's id. */
  onError: (error: unknown) => void;
}

export const DEFAULT_CALLBACK_OPTIONS: CallbackOptions = {
  sender: null,
  pollMs: 2000,
  onError: (error) => console.error('Callback error:', error),
};

const READER = 'callbacks';

/** Whether this entry ends what the proposer waits for: refused, rejected, carried out or failed. */
function isFinal(entry: AuditEntry): boolean {
  if (entry.subject.type !== 'action') return false;
  if (entry.eventType === 'action.evaluated') return entry.payload.decision === 'deny';
  return ['action.rejected', 'action.executed', 'action.failed'].includes(entry.eventType);
}

/**
 * Calls back the workflows that wait for their actions (ADR 0024). It reads the audit log past a
 * cursor. A resume is one-shot. The proposer can poll if a crash interrupts that attempt.
 */
export class CallbackService {
  readonly #pool: Pool;
  readonly #options: CallbackOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #working: Promise<void> | undefined;
  #kickedWhileWorking = false;

  constructor(pool: Pool, options: CallbackOptions = DEFAULT_CALLBACK_OPTIONS) {
    this.#pool = pool;
    this.#options = options;
  }

  /** Whether a proposal may ask to be called back at this URL. */
  accepts(url: string): boolean {
    return this.#options.sender?.owns(url) ?? false;
  }

  /** Reports every final state recorded since the last pass. */
  async runOnce(): Promise<void> {
    const sender = this.#options.sender;
    if (!sender) return;
    for (;;) {
      const entries = await readAuditAfterCursor(this.#pool, READER);
      if (entries.length === 0) return;
      for (const entry of entries) {
        if (isFinal(entry)) await this.#report(sender, entry.subject.id, entry.seq);
        else await moveAuditCursor(this.#pool, READER, entry.seq);
      }
    }
  }

  async #report(sender: CallbackSender, actionId: string, seq: number): Promise<void> {
    const callback = await reserveCallback(this.#pool, READER, seq, actionId);
    if (!callback) return;
    try {
      if (!sender.owns(callback.url)) throw new Error('Callback destination changed');
      await sender.post(callback.url, this.#outcome(await getAction(this.#pool, actionId)));
    } catch {
      // Transport errors can contain the secret resume URL or the remote response.
      await finishCallback(this.#pool, actionId, callback.caseId, seq, false);
      this.#options.onError(new Error('Unconfirmed callback for action ' + actionId + '. Poll its outcome.'));
      return;
    }
    await finishCallback(this.#pool, actionId, callback.caseId, seq, true);
  }

  async outcome(actionId: string, caller: AuthenticatedAgent): Promise<JsonObject> {
    const action = await getAction(this.#pool, actionId);
    if (caller.run || action.runId || action.agentId !== caller.agent.id) {
      throw new PermissionError('Only the original external proposer can retrieve this outcome');
    }
    return this.#outcome(action);
  }

  #outcome(action: Action): JsonObject {
    return {
      event: ['approved', 'queued', 'executing'].includes(action.status) ? 'pending' : 'finished',
      actionId: action.id,
      type: action.type,
      status: action.status,
      decision: action.decision ? { by: `${action.decision.by.type}:${action.decision.by.id}`, comment: action.decision.comment } : null,
      reason: action.status === 'rejected' ? (action.decision?.comment ?? action.riskReason) : null,
      result: action.execution?.result ?? null,
      error: action.execution?.error ?? null,
      ...(action.execution?.reconciliation ? { reconciliation: action.execution.reconciliation } : {}),
    };
  }

  /** Polls now and then every `pollMs`, plus immediately whenever `kick()` is called. */
  start(): void {
    if (this.#timer || !this.#options.sender) return;
    this.#timer = setInterval(() => this.kick(), this.#options.pollMs);
    this.kick();
  }

  /** Triggers an immediate callback pass without overlapping one already in progress. */
  kick(): void {
    if (!this.#timer || !this.#options.sender) return;
    if (this.#working) {
      this.#kickedWhileWorking = true;
      return;
    }
    this.#working = (async () => {
      try {
        do {
          this.#kickedWhileWorking = false;
          await this.runOnce();
        } while (this.#kickedWhileWorking);
      } catch (error) {
        this.#options.onError(error);
      } finally {
        this.#working = undefined;
      }
    })();
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#working;
  }
}
