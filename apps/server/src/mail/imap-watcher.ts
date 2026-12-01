import { ImapFlow } from 'imapflow';
import type { IncomingMessage } from '@trimtab/db';
import { parseMail } from './parse-mail.ts';

export interface ImapSettings {
  host: string;
  port: number;
  /** TLS from the start (port 993). False for plain or STARTTLS (local test servers). */
  secure: boolean;
  user: string;
  password: string;
  mailbox: string;
}

/** Connects to the IMAP server, checks that the configured mailbox exists, and logs out. */
export async function checkImapConnection(settings: ImapSettings): Promise<string> {
  const { host, port, secure, user, password, mailbox } = settings;
  const client = new ImapFlow({ host, port, secure, auth: { user, pass: password }, logger: false });
  await client.connect();
  try {
    const boxes = await client.list();
    if (!boxes.some((box) => box.path.toLowerCase() === mailbox.toLowerCase())) {
      throw new Error(`Mailbox "${mailbox}" was not found on ${host}`);
    }
    return `${host} accepts the login (${mailbox})`;
  } finally {
    await client.logout().catch(() => undefined);
  }
}

export interface MailWatcherOptions {
  pollMs: number;
  onError: (error: unknown) => void;
}

/**
 * What became of a message: `new` to Trimtab (stored or handled), `known` already, or `left` for
 * people, because it is none of Trimtab's business (a mailbox used for approval replies only).
 */
export type Delivery = 'new' | 'known' | 'left';

export type DeliverMail = (message: IncomingMessage) => Promise<Delivery>;

/** Marks messages Trimtab has stored, so they aren't fetched again even if a person reads them. */
const IMPORTED = '$TrimtabImported';

/**
 * Ingress for mail (ADR 0009): polls a mailbox over IMAP and hands every message not yet imported
 * to `deliver`, which decides where it goes (an approval reply, a case's conversation, or nowhere). The
 * Message-ID is unique in the database, so a message fetched twice (e.g. after a crash before
 * flagging) is stored once.
 */
export class ImapMailWatcher {
  readonly #settings: ImapSettings;
  readonly #deliver: DeliverMail;
  readonly #options: MailWatcherOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #polling: Promise<number> | undefined;

  constructor(settings: ImapSettings, deliver: DeliverMail, options: MailWatcherOptions) {
    this.#settings = settings;
    this.#deliver = deliver;
    this.#options = options;
  }

  /** Imports every message not imported yet. Returns how many were new to Trimtab. */
  async pollOnce(): Promise<number> {
    const { host, port, secure, user, password, mailbox } = this.#settings;
    const client = new ImapFlow({ host, port, secure, auth: { user, pass: password }, logger: false });
    await client.connect();
    let imported = 0;
    try {
      const lock = await client.getMailboxLock(mailbox);
      try {
        const uids = (await client.search({ unKeyword: IMPORTED }, { uid: true })) || [];
        for (const uid of uids) {
          const fetched = await client.fetchOne(String(uid), { source: true }, { uid: true });
          if (!fetched || !fetched.source) continue;
          const delivery = await this.#deliver(await parseMail(fetched.source));
          if (delivery === 'new') imported += 1;
          // A message left for people stays unread, so they still notice it; the keyword keeps
          // Trimtab from fetching it again.
          await client.messageFlagsAdd(String(uid), delivery === 'left' ? [IMPORTED] : ['\\Seen', IMPORTED], { uid: true });
        }
      } finally {
        lock.release();
      }
    } finally {
      await client.logout();
    }
    return imported;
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
    this.#timer = setInterval(run, this.#options.pollMs);
    run();
  }

  async stop(): Promise<void> {
    clearInterval(this.#timer);
    this.#timer = undefined;
    await this.#polling;
  }
}
