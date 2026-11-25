import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { ImapFlow } from 'imapflow';
import { ImapMailWatcher, type ImapSettings } from '../src/mail/imap-watcher.ts';
import { useTestApp } from './helpers.ts';

// Needs the local GreenMail server: `npm run services:up` (see docker-compose.yml).
const IMAP: ImapSettings = {
  host: process.env.TRIMTAB_TEST_IMAP_HOST ?? '127.0.0.1',
  port: Number(process.env.TRIMTAB_TEST_IMAP_PORT ?? 3143),
  secure: false,
  user: 'support',
  password: 'support',
  mailbox: 'INBOX',
};

const context = useTestApp();

/** Puts a message into the test mailbox, as if a customer had sent it. */
async function deliver(lines: string[]): Promise<void> {
  const client = new ImapFlow({ host: IMAP.host, port: IMAP.port, secure: false, auth: { user: IMAP.user, pass: IMAP.password }, logger: false });
  await client.connect();
  try {
    await client.append(IMAP.mailbox, Buffer.from(lines.join('\r\n')));
  } finally {
    await client.logout();
  }
}

function customerMail(messageId: string, subject: string, extraHeaders: string[] = [], body = 'Hello'): string[] {
  return [
    `Message-ID: <${messageId}>`,
    ...extraHeaders,
    'From: Casey Customer <customer@example.com>',
    'To: support@trimtab.test',
    `Subject: ${subject}`,
    `Date: ${new Date().toUTCString()}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    body,
  ];
}

test('the watcher imports new mail from the mailbox once, threading replies into their case', async () => {
  const watcher = new ImapMailWatcher(IMAP, async (message) => ((await context.services.messages.receive(message)) === null ? 'known' : 'new'), {
    pollMs: 60_000,
    onError: (e) => assert.fail(String(e)),
  });
  // Earlier runs may have left mail in the in-memory mailbox; it is flagged as imported or imports harmlessly.
  await watcher.pollOnce();
  const before = (await context.services.cases.list()).length;

  const first = `${randomUUID()}@customer.example`;
  await deliver(customerMail(first, 'Can I export my workouts?', [], 'Is there a CSV export?'));
  assert.equal(await watcher.pollOnce(), 1);
  assert.equal(await watcher.pollOnce(), 0, 'imported mail is flagged and not fetched again');

  const cases = await context.services.cases.list();
  assert.equal(cases.length, before + 1);
  const opened = cases.find((c) => c.title === 'Can I export my workouts?')!;

  await deliver(customerMail(`${randomUUID()}@customer.example`, 'Re: Can I export my workouts?', [`In-Reply-To: <${first}>`], 'All of 2026, please.'));
  assert.equal(await watcher.pollOnce(), 1);
  assert.equal((await context.services.cases.list()).length, before + 1, 'the reply opened no new case');

  const messages = await context.services.messages.ofCase(opened.id);
  assert.deepEqual(
    messages.map((m) => m.text),
    ['Is there a CSV export?', 'All of 2026, please.'],
  );
});
