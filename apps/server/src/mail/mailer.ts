import type { SmtpSettings } from '@trimtab/connectors';
import nodemailer, { type Transporter } from 'nodemailer';

/** A mail Trimtab sends to its own users (notifications), as opposed to an agent's action. */
export interface SystemMail {
  to: string;
  subject: string;
  text: string;
  /** Without angle brackets. */
  messageId: string;
  inReplyTo?: string;
}

/** Sends Trimtab's own mail. A strategy, so tests can capture mail instead of sending it. */
export interface Mailer {
  readonly from: { address: string; name?: string };
  send(mail: SystemMail): Promise<void>;
  close(): void;
}

export class SmtpMailer implements Mailer {
  readonly from: { address: string; name?: string };
  readonly #transport: Transporter;

  constructor(smtp: SmtpSettings, from: { address: string; name?: string }) {
    this.from = from;
    this.#transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      auth: smtp.user ? { user: smtp.user, pass: smtp.password } : undefined,
    });
  }

  async send(mail: SystemMail): Promise<void> {
    await this.#transport.sendMail({
      from: this.from.name ? { name: this.from.name, address: this.from.address } : this.from.address,
      to: mail.to,
      subject: mail.subject,
      text: mail.text,
      messageId: `<${mail.messageId}>`,
      inReplyTo: mail.inReplyTo ? `<${mail.inReplyTo}>` : undefined,
      references: mail.inReplyTo ? [`<${mail.inReplyTo}>`] : undefined,
    });
  }

  close(): void {
    this.#transport.close();
  }
}
