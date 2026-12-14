import type { Action, Message } from '@trimtab/core';
import { ImapFlow } from 'imapflow';
import nodemailer, { type Transporter } from 'nodemailer';
import MailComposer from 'nodemailer/lib/mail-composer/index.js';
import { actionType, RETRACTION_PAYLOAD } from './action-types.ts';
import type { ActionTypeSpec, Connector, ConnectorDescription, ConnectorResult, ExecutionContext, SentMessage, UndoMethod } from './connector.ts';

export interface SmtpSettings {
  host: string;
  port: number;
  /** TLS from the start (port 465). False for plain or STARTTLS. */
  secure: boolean;
  /** Without user, no authentication (local test servers). */
  user?: string;
  password?: string;
}

/** Verifies an SMTP connection and credentials without sending mail. */
export async function checkSmtpConnection(settings: SmtpSettings): Promise<string> {
  const { host, port, secure, user, password } = settings;
  const transport = nodemailer.createTransport({ host, port, secure, auth: user ? { user, pass: password } : undefined });
  try {
    await transport.verify();
    return `${host} accepts the login`;
  } finally {
    transport.close();
  }
}

export interface ImapDraftSettings {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  password: string;
  /** Where drafts are saved; created if missing. */
  mailbox: string;
}

export interface MailConnectorSettings {
  smtp: SmtpSettings;
  from: { address: string; name?: string };
  /** Enables mail.draft: drafts are saved in this IMAP folder for a person to send. */
  drafts?: ImapDraftSettings;
}

const CASE_REFERENCE = /\[TT-\d+\]/i;
const MAX_REFERENCES = 20;

const bracket = (id: string) => `<${id}>`;
const unbracket = (id: string) => id.trim().replace(/^<|>$/g, '');

/** How a mail fits into the case's conversation. */
interface Threading {
  inReplyTo: string | null;
  references: string[];
}

/**
 * The message a mail answers: the one named in `inReplyTo`, else the newest mail the recipient sent
 * in this case. Agents don't need to know Message-IDs to reply in the customer's thread.
 */
function thread(messages: Message[], to: string, inReplyTo: string | undefined): Threading {
  const parent = inReplyTo
    ? messages.find((m) => m.messageId === unbracket(inReplyTo))
    : messages.filter((m) => m.direction === 'in' && m.from.address.toLowerCase() === to.toLowerCase()).at(-1);
  if (!parent) return { inReplyTo: inReplyTo ? unbracket(inReplyTo) : null, references: inReplyTo ? [unbracket(inReplyTo)] : [] };
  const references = [...new Set([...parent.references, parent.messageId])].slice(-MAX_REFERENCES);
  return { inReplyTo: parent.messageId, references };
}

/**
 * Sends mail over SMTP and saves drafts over IMAP (phase 2, work package 2). Every mail carries the
 * case reference in its subject and threads into the customer's conversation, so replies find
 * their case (ADR 0009).
 */
export class MailConnector implements Connector {
  readonly id = 'mail';
  readonly actionTypes: readonly ActionTypeSpec[];
  readonly #settings: MailConnectorSettings;
  readonly #transport: Transporter;
  readonly #domain: string;

  constructor(settings: MailConnectorSettings) {
    this.#settings = settings;
    this.actionTypes = settings.drafts ? [actionType('mail.send'), actionType('mail.draft')] : [actionType('mail.send')];
    const { host, port, secure, user, password } = settings.smtp;
    this.#transport = nodemailer.createTransport({ host, port, secure, auth: user ? { user, pass: password } : undefined });
    this.#domain = settings.from.address.split('@')[1] ?? 'trimtab.invalid';
  }

  describe(): ConnectorDescription {
    const { smtp, from, drafts } = this.#settings;
    return {
      name: 'Mail',
      real: true,
      details: [
        { label: 'Sends from', value: from.name ? `${from.name} <${from.address}>` : from.address },
        { label: 'SMTP', value: `${smtp.host}:${smtp.port}${smtp.secure ? ', TLS' : ''}${smtp.user ? `, as ${smtp.user}` : ''}` },
        ...(drafts ? [{ label: 'Drafts', value: `${drafts.mailbox} on ${drafts.host}:${drafts.port}` }] : []),
      ],
    };
  }

  /** Logs in to the SMTP server without sending anything. */
  async check(): Promise<string> {
    await this.#transport.verify();
    return `${this.#settings.smtp.host} accepts the login`;
  }

  /** Closes the SMTP connection pool. */
  close(): void {
    this.#transport.close();
  }

  /**
   * A draft can be deleted. A sent mail can't be taken back, only answered: undoing it sends a
   * retraction in the same thread (ADR 0027), so it doesn't count as reversible.
   */
  get undo(): readonly UndoMethod[] {
    const retract: UndoMethod = { type: 'mail.send', how: 'Sends a retraction to the recipient in the same thread', restores: false, payload: RETRACTION_PAYLOAD };
    return this.#settings.drafts ? [retract, { type: 'mail.draft', how: 'Deletes the draft', restores: true }] : [retract];
  }

  async compensate(original: Action, context: ExecutionContext, undo: Action): Promise<ConnectorResult> {
    if (original.type === 'mail.send') return this.#retract(original, context, undo);
    const settings = this.#settings.drafts;
    const messageId = original.execution?.result?.messageId;
    if (original.type !== 'mail.draft' || !settings || typeof messageId !== 'string') {
      throw new Error(`The mail connector can't undo this ${original.type}`);
    }
    const client = new ImapFlow({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      auth: { user: settings.user, pass: settings.password },
      logger: false,
    });
    await client.connect();
    try {
      const lock = await client.getMailboxLock(settings.mailbox);
      try {
        const found = (await client.search({ header: { 'message-id': bracket(messageId) } }, { uid: true })) || [];
        if (found.length === 0) return { summary: `The draft to ${String(original.target.to)} was deleted already` };
        await client.messageDelete(found, { uid: true });
        return { summary: `Deleted the draft to ${String(original.target.to)}` };
      } finally {
        lock.release();
      }
    } finally {
      await client.logout();
    }
  }

  /** Answers a sent mail with a retraction: the person's text, or a plain one if they wrote none. */
  async #retract(original: Action, context: ExecutionContext, undo: Action): Promise<ConnectorResult> {
    const messageId = original.execution?.result?.messageId;
    if (typeof messageId !== 'string') throw new Error('The mail was never sent, so there is nothing to retract');
    const subject = String(original.payload.subject);
    const written = typeof undo.payload.body === 'string' ? undo.payload.body.trim() : '';
    const body = written || `Please disregard our previous message "${subject}". It was sent in error.`;
    // As its own mail.send: threaded under the original, idempotent per undo action, filed into the conversation.
    const retraction: Action = {
      ...undo,
      type: 'mail.send',
      target: { to: String(original.target.to), inReplyTo: messageId },
      payload: { subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`, body },
    };
    const sent = await this.execute(retraction, context);
    return { ...sent, summary: `Retracted the mail to ${String(original.target.to)}: ${String(sent.summary)}` };
  }

  async reconcile(action: Action, context: Pick<ExecutionContext, 'case'>): Promise<ConnectorResult | null> {
    if (action.type !== 'mail.send' && action.type !== 'mail.send.undo') return null;
    const messageId = `action-${action.id}@${this.#domain}`;
    const sent = (await context.case.messages()).find(message => message.direction === 'out' && message.messageId === messageId);
    if (!sent || !sent.to[0]) return null;
    const label = action.type === 'mail.send.undo' ? 'Retracted the mail to' : 'Mail to';
    return { summary: `${label} ${sent.to[0]}: ${sent.subject} (sent before a retry)`, messageId, sent: true };
  }

  async execute(action: Action, context: ExecutionContext): Promise<ConnectorResult> {
    const to = String(action.target.to);
    const subjectGiven = String(action.payload.subject);
    const subject = CASE_REFERENCE.test(subjectGiven) ? subjectGiven : `${subjectGiven} [${context.case.reference}]`;
    const messages = await context.case.messages();
    const threading = thread(messages, to, typeof action.target.inReplyTo === 'string' ? action.target.inReplyTo : undefined);
    // Derived from the action, so a retried execution recognises a mail it already sent.
    const messageId = `action-${action.id}@${this.#domain}`;
    const mail = {
      from: this.#settings.from.name ? { name: this.#settings.from.name, address: this.#settings.from.address } : this.#settings.from.address,
      to,
      subject,
      text: String(action.payload.body),
      messageId: bracket(messageId),
      inReplyTo: threading.inReplyTo ? bracket(threading.inReplyTo) : undefined,
      references: threading.references.map(bracket),
    };

    if (action.type === 'mail.draft') {
      await this.#saveDraft(new MailComposer(mail).compile());
      return { summary: `Draft saved for ${to}: ${subject}`, messageId, draft: true };
    }

    if (messages.some((m) => m.direction === 'out' && m.messageId === messageId)) {
      return { summary: `Mail to ${to}: ${subject} (sent before a retry)`, messageId, sent: true };
    }
    await this.#transport.sendMail(mail);
    const sent: SentMessage = {
      messageId,
      inReplyTo: threading.inReplyTo,
      references: threading.references,
      from: { address: this.#settings.from.address, name: this.#settings.from.name ?? null },
      to: [to],
      subject,
      text: mail.text,
      sentAt: new Date(),
    };
    await context.recordSentMessage(sent);
    return { summary: `Mail to ${to}: ${subject}`, messageId, sent: true };
  }

  async #saveDraft(compiled: { build(): Promise<Buffer> }): Promise<void> {
    const settings = this.#settings.drafts!;
    const client = new ImapFlow({
      host: settings.host,
      port: settings.port,
      secure: settings.secure,
      auth: { user: settings.user, pass: settings.password },
      logger: false,
    });
    await client.connect();
    try {
      const existing = await client.list();
      if (!existing.some((box) => box.path === settings.mailbox)) await client.mailboxCreate(settings.mailbox);
      await client.append(settings.mailbox, await compiled.build(), ['\\Draft']);
    } finally {
      await client.logout();
    }
  }
}
