import { ImapFlow } from 'imapflow';
import type { MessageService } from '../services/message-service.ts';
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

export interface MailWatcherOptions {
  pollMs: number;
  onError: (error: unknown) => void;
}

/** Marks messages Trimtab has stored, so they aren't fetched again even if a person reads them. */
const IMPORTED = '$TrimtabImported';

/**
 * Ingress for mail (ADR 0009): polls a mailbox over IMAP and hands every message not yet imported
 * to the MessageService, which threads it into a case. The Message-ID is unique in the database,
 * so a message fetched twice (e.g. after a crash before flagging) is stored once.
 */
export class ImapMailWatcher {
  readonly #settings: ImapSettings;
  readonly #messages: MessageService;
  readonly #options: MailWatcherOptions;
  #timer: ReturnType<typeof setInterval> | undefined;
  #polling: Promise<number> | undefined;

  constructor(settings: ImapSettings, messages: MessageService, options: MailWatcherOptions) {
    this.#settings = settings;
    this.#messages = messages;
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
          const stored = await this.#messages.receive(await parseMail(fetched.source));
          if (stored) imported += 1;
          await client.messageFlagsAdd(String(uid), ['\\Seen', IMPORTED], { uid: true });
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
