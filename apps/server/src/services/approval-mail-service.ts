import { createHash, randomInt, randomUUID } from 'node:crypto';
import { actorOf, caseReference, fieldsAsText, hasRole, type Action, type Actor, type User } from '@trimtab/core';
import {
  createApprovalRequest,
  findApprovalRequestByCodeHash,
  findUserByEmail,
  getCase,
  getUser,
  isApprovalNotification,
  listEmailApprovers,
  recordFollowup,
  recordRefusedReply,
  useApprovalRequest,
  type IncomingMessage,
  type Pool,
} from '@trimtab/db';
import type { OpenedPullRequest } from '@trimtab/connectors';
import type { Mailer } from '../mail/mailer.ts';
import type { ActionService } from './action-service.ts';

/** Who the audit log records for notifications and for checking replies. */
const NOTIFIER: Actor = { type: 'system', id: 'notifier' };

// No 0/O, 1/I/L: codes are typed or read aloud.
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CODE_IN_SUBJECT = /\[Trimtab approval ([A-Z0-9]{4}-[A-Z0-9]{4})\]/i;
const APPROVE_WORDS = new Set(['approve', 'approved', 'yes', 'ok']);
const REJECT_WORDS = new Set(['reject', 'rejected', 'no', 'deny']);

export interface ApprovalMailOptions {
  /** Where the console is reached, for links in notifications. */
  publicUrl: string;
  /** How long a code in a notification can be used. */
  codeTtlHours: number;
  onError: (error: unknown) => void;
}

function newCode(): string {
  const chars = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]);
  return `${chars.slice(0, 4).join('')}-${chars.slice(4).join('')}`;
}

function hashCode(code: string): string {
  return createHash('sha256').update(code.toUpperCase(), 'utf8').digest('hex');
}

/**
 * The reply's own words: everything before the quoted notification (`>` lines, "On … wrote:",
 * "Am … schrieb:", forwarded headers), so the decision isn't read from the quote.
 */
export function ownWords(text: string): string {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const end = lines.findIndex(
    (line) =>
      /^\s*>/.test(line) ||
      /^\s*On .+ wrote:\s*$/i.test(line) ||
      /^\s*Am .+ schrieb.*:\s*$/i.test(line) ||
      /^\s*-{2,}\s*(Original Message|Ursprüngliche Nachricht)/i.test(line) ||
      /^\s*(From|Von):\s/i.test(line),
  );
  return (end === -1 ? lines : lines.slice(0, end)).join('\n').trim();
}

/** The decision a reply states with its first word, and the rest as comment. */
export function readDecision(text: string): { approve: boolean; comment: string | null } | null {
  const words = ownWords(text);
  const match = /^([A-Za-z]+)[\s.,:;!-]*([\s\S]*)$/.exec(words);
  if (!match) return null;
  const word = match[1]!.toLowerCase();
  const approve = APPROVE_WORDS.has(word) ? true : REJECT_WORDS.has(word) ? false : null;
  if (approve === null) return null;
  const comment = match[2]!.replace(/\s+/g, ' ').trim();
  return { approve, comment: comment || null };
}

function describeAction(action: Action): string {
  if (action.type === 'mail.send' || action.type === 'mail.draft') {
    return [`To: ${String(action.target.to)}`, `Subject: ${String(action.payload.subject)}`, '', String(action.payload.body)].join('\n');
  }
  const payload = Object.keys(action.payload).length > 0 ? ['', 'Payload', fieldsAsText(action.payload)] : [];
  return ['Target', fieldsAsText(action.target), ...payload].join('\n');
}

/**
 * Asks approvers by mail to decide queued actions, and decides actions from their replies
 * (ADR 0011). Email can be spoofed, so a reply only counts with the one-time code of a mail sent to
 * that approver, from that approver's address, for a T2 action; T3 always needs the console.
 */
export class ApprovalMailService {
  readonly #pool: Pool;
  readonly #actions: ActionService;
  readonly #mailer: Mailer | null;
  readonly #options: ApprovalMailOptions;
  readonly #domain: string;
  /** Notifications on their way; they go out in the background, so a proposal doesn't wait for SMTP. */
  readonly #pending = new Set<Promise<void>>();

  constructor(pool: Pool, actions: ActionService, mailer: Mailer | null, options: ApprovalMailOptions) {
    this.#pool = pool;
    this.#actions = actions;
    this.#mailer = mailer;
    this.#options = options;
    this.#domain = mailer?.from.address.split('@')[1] ?? 'trimtab.invalid';
  }

  /** Notifies every approver who wants mail. Never throws: a failed notification must not fail a proposal. */
  notifyQueued(action: Action): Promise<void> {
    return this.#track(this.#notify(action).catch(this.#options.onError));
  }

  /**
   * Tells every approver who wants mail that an action opened a pull request: the next step is a
   * person's review on GitHub. Never throws: a failed notification must not fail the execution.
   */
  notifyPullRequest(action: Action, pull: OpenedPullRequest): Promise<void> {
    return this.#track(this.#notifyPullRequest(action, pull).catch(this.#options.onError));
  }

  /** Resolves once every notification started so far has gone out or failed; for tests and shutdown. */
  async settled(): Promise<void> {
    while (this.#pending.size > 0) await Promise.allSettled([...this.#pending]);
  }

  #track(notification: Promise<void>): Promise<void> {
    this.#pending.add(notification);
    return notification.finally(() => this.#pending.delete(notification));
  }

  async #notifyPullRequest(action: Action, pull: OpenedPullRequest): Promise<void> {
    if (!this.#mailer) return;
    const caseOfAction = await getCase(this.#pool, action.caseId);
    const reference = caseReference(caseOfAction.number);
    const what = pull.draft ? 'Draft pull request' : 'Pull request ready for review';
    const text = [
      `${action.type} by agent ${action.agentId} in case ${reference} “${caseOfAction.title}” opened ${pull.repo}#${pull.number}${pull.draft ? ' as a draft: the agent left points open, see its description' : ''}.`,
      '',
      pull.url,
      '',
      `The case, with how it came about: ${this.#options.publicUrl.replace(/\/$/, '')}/#/cases/${caseOfAction.id}`,
    ].join('\n');
    for (const approver of await listEmailApprovers(this.#pool)) {
      await this.#mailer.send({
        to: approver.email!,
        subject: `[Trimtab] ${what}: ${caseOfAction.title} (${reference})`,
        text,
        messageId: `notice-${randomUUID()}@${this.#domain}`,
      });
    }
  }

  async retry(action: Action, recipient: string): Promise<boolean> {
    if (!this.#mailer) throw new Error('Mail service unavailable');
    const approver = (await listEmailApprovers(this.#pool)).find(person => person.id === recipient);
    if (!approver || action.status !== 'queued') return false;
    await this.#sendApproval(action, approver, this.#mailer);
    return true;
  }

  async #notify(action: Action): Promise<void> {
    if (!this.#mailer) return;
    for (const approver of await listEmailApprovers(this.#pool)) {
      try {
        await this.#sendApproval(action, approver, this.#mailer);
      } catch (error) {
        await recordFollowup(this.#pool, action, { kind: 'approval_mail', recipient: approver.id }, 'failed');
        this.#options.onError(error);
      }
    }
  }

  async #sendApproval(action: Action, approver: User, mailer: Mailer): Promise<void> {
    const caseOfAction = await getCase(this.#pool, action.caseId);
    const reference = caseReference(caseOfAction.number);
    const link = `${this.#options.publicUrl.replace(/\/$/, '')}/#/cases/${caseOfAction.id}`;
    const byMail = action.riskTier !== 'T3';
    const intro = [
      `Agent ${action.agentId} wants to ${action.type} in case ${reference} “${caseOfAction.title}”.`,
      '',
      `Agent's reason: ${action.reason}`,
      `Policy: ${action.riskTier} – ${action.riskReason ?? ''}`,
      '',
      '--- What it would do ---',
      describeAction(action),
      '------------------------',
      '',
    ];

    if (!byMail) {
      await mailer.send({
        to: approver.email!,
        subject: `[Trimtab] ${action.riskTier} action waits for you in the console: ${action.type} for ${reference}`,
        text: [...intro, `${action.riskTier} actions can only be decided in the console: ${link}`].join('\n'),
        messageId: `notice-${randomUUID()}@${this.#domain}`,
      });
      return;
    }
    const code = newCode();
    const expiresAt = new Date(Date.now() + this.#options.codeTtlHours * 3600_000);
    const messageId = `approval-${randomUUID()}@${this.#domain}`;
    // The request is stored before the mail goes out, so a reply can never arrive for an unknown code.
    await createApprovalRequest(this.#pool, {
      revision: action.revision,
      actionId: action.id,
      caseId: action.caseId,
      userId: approver.id,
      codeHash: hashCode(code),
      messageId,
      expiresAt,
      by: NOTIFIER,
    });
    await mailer.send({
      to: approver.email!,
      subject: `[Trimtab approval ${code}] ${action.type} for ${reference}`,
      text: [
        ...intro,
        'Reply to this mail with APPROVE or REJECT as the first word, optionally followed by a comment.',
        `The code in the subject works once, only from ${approver.email}, until ${expiresAt.toISOString().slice(0, 16).replace('T', ' ')} UTC.`,
        `Or decide in the console: ${link}`,
      ].join('\n'),
      messageId,
    });
  }

  /**
   * Handles an incoming mail if it is a reply to a notification (or a notification itself, coming
   * back into the mailbox). Returns true if the mail was handled here and must not be filed as
   * customer mail.
   */
  async handleReply(message: IncomingMessage): Promise<boolean> {
    // Trimtab's own mail coming back into the mailbox (notifications, confirmations, copies of sent
    // mail) is handled here and dropped: it is never a decision and never customer mail. Without this,
    // a confirmation could be read as a reply and answered, in a loop. Sent customer mail is filed
    // when it is sent.
    const fromTrimtab = this.#mailer !== null && message.from.address.toLowerCase() === this.#mailer.from.address.toLowerCase();
    if (fromTrimtab || (await isApprovalNotification(this.#pool, message.messageId))) return true;
    const code = CODE_IN_SUBJECT.exec(message.subject)?.[1];
    if (!code) return false;

    const request = await findApprovalRequestByCodeHash(this.#pool, hashCode(code));
    const refuse = (reason: string, action?: Action, notify?: User) => this.#refuse(message, reason, action, notify);
    if (!request) return refuse('unknown code');

    const action = await this.#actions.get(request.actionId);
    const approver = await getUser(this.#pool, request.userId);
    const sender = await findUserByEmail(this.#pool, message.from.address);
    // Only the approver the code was sent to may use it; anyone else learns nothing from the answer.
    if (sender?.id !== approver.id) return refuse('the sender is not the approver this code was sent to', action);
    if (request.usedAt) return refuse('this code was used already', action, approver);
    if (request.revision !== action.revision) return refuse('the action changed, refresh in the console', action, approver);
    if (new Date(request.expiresAt) < new Date()) return refuse('this code has expired', action, approver);
    if (approver.status !== 'active' || !hasRole(approver.role, 'approver')) return refuse('the approver may not decide', action, approver);
    if (action.status !== 'queued') return refuse(`the action is ${action.status} already`, action, approver);
    if (action.riskTier === 'T3') return refuse('T3 actions can only be decided in the console', action, approver);
    const decision = readDecision(message.text);
    if (!decision) return refuse('the reply does not start with APPROVE or REJECT', action, approver);
    if (!(await useApprovalRequest(this.#pool, request.id))) return refuse('this code was used already', action, approver);

    const decided = await this.#actions.decide(action.id, {
      revision: request.revision,
      approve: decision.approve,
      by: actorOf(approver),
      comment: decision.comment,
      channel: 'email',
      viaMessageId: message.messageId,
    });
    await this.#confirm(approver, `${decided.status === 'approved' ? 'Approved' : 'Rejected'}: ${action.type}. Thank you.`, message);
    return true;
  }

  async #refuse(message: IncomingMessage, reason: string, action?: Action, notify?: User): Promise<true> {
    await recordRefusedReply(this.#pool, {
      actionId: action?.id ?? null,
      caseId: action?.caseId ?? null,
      from: message.from.address,
      messageId: message.messageId,
      reason,
      by: NOTIFIER,
    });
    // Answer only the registered approver, never an unknown sender (no backscatter, nothing for a spoofer).
    if (notify) await this.#confirm(notify, `Not decided: ${reason}. Use the console if needed.`, message);
    return true;
  }

  /** A short answer to the approver. Its subject carries no code, so it can never be read as a decision. */
  async #confirm(approver: User, text: string, reply: IncomingMessage): Promise<void> {
    if (!this.#mailer || !approver.email) return;
    await this.#mailer
      .send({
        to: approver.email,
        subject: 'Trimtab: your reply was processed',
        text,
        messageId: `confirm-${randomUUID()}@${this.#domain}`,
        inReplyTo: reply.messageId,
      })
      .catch(this.#options.onError);
  }
}
