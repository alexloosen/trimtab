import { createHash } from 'node:crypto';
import type { IncomingMessage } from '@trimtab/db';
import { simpleParser, type AddressObject } from 'mailparser';

/** `<abc@host>` → `abc@host`; Message-IDs are stored without angle brackets. */
export function normalizeMessageId(id: string): string {
  return id.trim().replace(/^<|>$/g, '');
}

function addresses(field: AddressObject | AddressObject[] | undefined): string[] {
  const objects = Array.isArray(field) ? field : field ? [field] : [];
  return objects.flatMap((object) => object.value.map((entry) => entry.address).filter((a): a is string => Boolean(a)));
}

/** Crude but safe fallback for HTML-only mail: drop tags, decode the common entities, tidy whitespace. */
function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Parses a raw RFC 5322 message into what Trimtab stores. Attachments are not stored (yet). */
export async function parseMail(source: Buffer): Promise<IncomingMessage> {
  const parsed = await simpleParser(source);
  const sender = parsed.from?.value[0];
  const references = Array.isArray(parsed.references) ? parsed.references : parsed.references ? parsed.references.split(/\s+/) : [];
  return {
    // A message without Message-ID still needs a stable identity, so importing it twice stays harmless.
    messageId: parsed.messageId
      ? normalizeMessageId(parsed.messageId)
      : `no-id-${createHash('sha256').update(source).digest('hex').slice(0, 32)}@trimtab`,
    inReplyTo: parsed.inReplyTo ? normalizeMessageId(parsed.inReplyTo) : null,
    references: references.filter(Boolean).map(normalizeMessageId),
    from: { address: sender?.address ?? 'unknown', name: sender?.name || null },
    to: addresses(parsed.to),
    subject: parsed.subject ?? '',
    text: parsed.text?.trim() || (typeof parsed.html === 'string' ? htmlToText(parsed.html) : ''),
    sentAt: parsed.date ?? new Date(),
  };
}
