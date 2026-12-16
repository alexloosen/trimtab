import type { Actor, Message } from '@trimtab/core';
import {
  getCase,
  listMessages,
  receiveMessage,
  recordHumanNote,
  recordIssueComment,
  type IncomingMessage,
  type ObservedIssueComment,
  type Pool,
  type ReceiveResult,
} from '@trimtab/db';
import { GITHUB_INGRESS } from './pull-request-service.ts';
import { requireSafeFields } from './data-boundary.ts';

/** Who the audit log records for messages that arrive by mail. */
export const MAIL_INGRESS: Actor = { type: 'system', id: 'mail' };

/** The conversation of a case: incoming mail, synced issue threads, and human steering notes. */
export class MessageService {
  readonly #pool: Pool;
  readonly #onEvent?: () => void;

  constructor(pool: Pool, onEvent?: () => void) {
    this.#pool = pool;
    this.#onEvent = onEvent;
  }

  /** Stores a message in the case it continues, or opens a new case. Null if it was stored before. */
  async receive(message: IncomingMessage): Promise<ReceiveResult | null> {
    requireSafeFields(message.messageId, message.inReplyTo, ...message.references, message.from.address, ...message.to);
    const received = await receiveMessage(this.#pool, message, MAIL_INGRESS);
    if (received) this.#onEvent?.();
    return received;
  }

  /** Stores a synced GitHub issue comment on its case. Null if it was stored before. */
  async recordIssueComment(caseId: string, comment: ObservedIssueComment): Promise<Message | null> {
    requireSafeFields(comment.repo, comment.author, comment.url);
    const recorded = await recordIssueComment(this.#pool, caseId, comment, GITHUB_INGRESS);
    if (recorded) this.#onEvent?.();
    return recorded;
  }

  /** Stores a human steering note on a case so agents see it via `case_messages`. */
  async addSteeringNote(caseId: string, text: string, authorName: string, by: Actor): Promise<Message> {
    const note = await recordHumanNote(this.#pool, caseId, { text, authorName }, by);
    this.#onEvent?.();
    return note;
  }

  /** Oldest first. Throws NotFoundError for an unknown case. */
  async ofCase(caseId: string): Promise<Message[]> {
    await getCase(this.#pool, caseId);
    return listMessages(this.#pool, caseId);
  }
}
