import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { Message } from '@trimtab/core';
import type { IncomingMessage } from '@trimtab/db';
import { tablesWithText } from '@trimtab/db/testing';
import { parseMail } from '../src/mail/parse-mail.ts';
import { apiClient, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

function mail(overrides: Partial<IncomingMessage> = {}): IncomingMessage {
  return {
    messageId: `${randomUUID()}@customer.example`,
    inReplyTo: null,
    references: [],
    from: { address: 'customer@example.com', name: 'Casey Customer' },
    to: ['support@trimtab.test'],
    subject: 'Can I export my workouts?',
    text: 'Hi, is there a way to export my workouts?',
    sentAt: new Date(),
    ...overrides,
  };
}

test('a new mail opens a case, recorded as system:mail without its body', async () => {
  const result = await context.services.messages.receive(mail());
  assert.ok(result);
  assert.equal(result.openedCase, true);
  assert.equal(result.case.title, 'Can I export my workouts?');
  assert.equal(result.case.source, 'mail');
  assert.ok(result.case.number > 0);

  const entries = (await api.auditEntries()).filter((e) => e.caseId === result.case.id);
  assert.deepEqual(
    entries.map((e) => [e.eventType, `${e.actor.type}:${e.actor.id}`]),
    [
      ['case.opened', 'system:mail'],
      ['message.received', 'system:mail'],
    ],
  );
  const received = entries[1]!.payload;
  assert.equal(received.from, 'customer@example.com');
  assert.equal(received.bodySha256, createHash('sha256').update('Hi, is there a way to export my workouts?').digest('hex'));
  assert.ok(!JSON.stringify(received).includes('is there a way'), 'the body stays out of the audit log');
});

test('imported mail and issue comments retain threading and useful text without storing credentials', async () => {
  const token = 'tt_' + 'X'.repeat(43);
  const text = 'Keep this context ' + token + ' password=UNSAFE_FIXTURE';
  const input = mail({ subject: text, text, from: { name: text, address: 'customer@example.com' } });
  const { messages } = context.services;
  const received = await messages.receive(input);
  assert.ok(received);
  assert.match(received.case.title, /Keep this context/);
  assert.equal(await messages.receive(input), null);
  const comment = { repo: 'team/alpha', issue: 1, commentId: 2, author: 'writer', body: text,
    occurredAt: new Date(), fromTrimtab: false, url: 'https://example.test/issue/1' };
  assert.ok(await messages.recordIssueComment(received.case.id, comment));
  assert.equal(await messages.recordIssueComment(received.case.id, comment), null);
  const thread = await messages.ofCase(received.case.id);
  assert.equal(thread.length, 2);
  for (const message of thread) assert.match(message.text, /Keep this context/);
  assert.deepEqual(await tablesWithText(context.pool, [token, 'UNSAFE_FIXTURE']), []);
  assert.equal((await api.verify()).ok, true);
});

test('a reply joins its case through In-Reply-To or References', async () => {
  const first = (await context.services.messages.receive(mail()))!;
  const byReplyTo = (await context.services.messages.receive(mail({ inReplyTo: first.message.messageId, subject: 'Re: export' })))!;
  assert.deepEqual([byReplyTo.openedCase, byReplyTo.case.id], [false, first.case.id]);

  const byReferences = (await context.services.messages.receive(
    mail({ references: ['unknown@elsewhere', byReplyTo.message.messageId], subject: 'Re: Re: export' }),
  ))!;
  assert.equal(byReferences.case.id, first.case.id);
});

test('a reply without headers joins its case through [TT-n] in the subject', async () => {
  const first = (await context.services.messages.receive(mail()))!;
  const reply = (await context.services.messages.receive(mail({ subject: `Re: Your request [TT-${first.case.number}]` })))!;
  assert.equal(reply.case.id, first.case.id);

  const unknown = (await context.services.messages.receive(mail({ subject: 'Re: [TT-999999]' })))!;
  assert.equal(unknown.openedCase, true, 'an unknown reference opens a new case');
});

test('the same message is stored once, however often it is received', async () => {
  const message = mail();
  assert.ok(await context.services.messages.receive(message));
  assert.equal(await context.services.messages.receive(message), null);
  const parallel = await Promise.all([1, 2, 3].map(() => context.services.messages.receive(mail({ messageId: 'race@example.com' }))));
  assert.equal(parallel.filter(Boolean).length, 1);
  const cases = await context.services.cases.list();
  assert.equal(cases.length, 2, 'the losing imports leave no empty case behind');
});

test('the conversation is readable over the API by everyone logged in, oldest first', async () => {
  const first = (await context.services.messages.receive(mail({ sentAt: new Date('2026-11-01T10:00:00Z') })))!;
  await context.services.messages.receive(mail({ inReplyTo: first.message.messageId, text: 'Second', sentAt: new Date('2026-11-02T10:00:00Z') }));

  const res = await api.inject({ method: 'GET', url: `/api/cases/${first.case.id}/messages` }, 'auditor');
  const messages = res.json<Message[]>();
  assert.deepEqual(
    messages.map((m) => [m.direction, m.text]),
    [
      ['in', 'Hi, is there a way to export my workouts?'],
      ['in', 'Second'],
    ],
  );
  assert.equal((await api.inject({ method: 'GET', url: `/api/cases/${first.case.id}/messages` }, 'anonymous')).statusCode, 401);
  assert.equal((await api.inject({ method: 'GET', url: '/api/cases/00000000-0000-4000-8000-000000000000/messages' }, 'auditor')).statusCode, 404);
});

test('mails sent in the same second stay in the order they arrived', async () => {
  const sameSecond = new Date('2026-11-24T10:00:00Z');
  const first = (await context.services.messages.receive(mail({ sentAt: sameSecond, text: 'First' })))!;
  for (const text of ['Second', 'Third', 'Fourth']) {
    await context.services.messages.receive(mail({ inReplyTo: first.message.messageId, sentAt: sameSecond, text }));
  }
  const messages = await context.services.messages.ofCase(first.case.id);
  assert.deepEqual(
    messages.map((m) => m.text),
    ['First', 'Second', 'Third', 'Fourth'],
  );
});

test('raw mail is parsed into what Trimtab stores', async () => {
  const raw = Buffer.from(
    [
      'Message-ID: <abc123@customer.example>',
      'In-Reply-To: <out-1@trimtab.test>',
      'References: <first@customer.example> <out-1@trimtab.test>',
      'From: "Casey Customer" <customer@example.com>',
      'To: support@trimtab.test, other@trimtab.test',
      'Subject: Re: Your request [TT-7]',
      'Date: Tue, 24 Nov 2026 10:00:00 +0000',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>Hello &amp; thanks</p><p>Line two<br>Line three</p>',
    ].join('\r\n'),
  );
  const parsed = await parseMail(raw);
  assert.equal(parsed.messageId, 'abc123@customer.example');
  assert.equal(parsed.inReplyTo, 'out-1@trimtab.test');
  assert.deepEqual(parsed.references, ['first@customer.example', 'out-1@trimtab.test']);
  assert.deepEqual(parsed.from, { address: 'customer@example.com', name: 'Casey Customer' });
  assert.deepEqual(parsed.to, ['support@trimtab.test', 'other@trimtab.test']);
  assert.equal(parsed.subject, 'Re: Your request [TT-7]');
  assert.equal(parsed.sentAt.toISOString(), '2026-11-24T10:00:00.000Z');
  assert.match(parsed.text, /Hello & thanks/);
  assert.match(parsed.text, /Line two\nLine three/);
});
