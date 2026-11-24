import type { Actor, Message } from '@trimtab/core';
import { getCase, listMessages, receiveMessage, type IncomingMessage, type Pool, type ReceiveResult } from '@trimtab/db';

/** Who the audit log records for messages that arrive by mail. */
export const MAIL_INGRESS: Actor = { type: 'system', id: 'mail' };

/** The conversation of a case: incoming mail is threaded into cases (ADR 0009). */
export class MessageService {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** Stores a message in the case it continues, or opens a new case. Null if it was stored before. */
  receive(message: IncomingMessage): Promise<ReceiveResult | null> {
    return receiveMessage(this.#pool, message, MAIL_INGRESS);
  }

  /** Oldest first. Throws NotFoundError for an unknown case. */
  async ofCase(caseId: string): Promise<Message[]> {
    await getCase(this.#pool, caseId);
    return listMessages(this.#pool, caseId);
  }
}
