import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import { defaultCatalog, MailConnector } from '@trimtab/connectors';
import type { Action } from '@trimtab/core';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { ImapMailWatcher, type ImapSettings } from '../src/mail/imap-watcher.ts';
import { createServices, type Services } from '../src/services/index.ts';
import { interruptCompletion, apiClient, useTestApp, fixedPolicy } from './helpers.ts';

// Needs the local GreenMail server: `npm run services:up`. Everything goes to the one test mailbox
// support@trimtab.test, which plays both the customer's and Trimtab's side.
const HOST = process.env.TRIMTAB_TEST_IMAP_HOST ?? '127.0.0.1';
const MAILBOX = 'support@trimtab.test';
const IMAP: ImapSettings = { host: HOST, port: 3143, secure: false, user: 'support', password: 'support', mailbox: 'INBOX' };

const context = useTestApp();
const api = apiClient(context);
const mail = new MailConnector({
  smtp: { host: HOST, port: 3025, secure: false },
  from: { address: MAILBOX, name: 'Trimtab Support' },
  drafts: { ...IMAP, mailbox: 'Drafts' },
});
let services: Services;

beforeEach(async () => {
  services = createServices(context.pool, fixedPolicy(context.policy), { catalog: defaultCatalog([mail]) });
  await api.registerAgent('clarifier');
});

after(() => mail.close());

async function withImap<T>(mailbox: string, work: (client: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({ host: HOST, port: 3143, secure: false, auth: { user: 'support', pass: 'support' }, logger: false });
  await client.connect();
  try {
    const lock = await client.getMailboxLock(mailbox);
    try {
      return await work(client);
    } finally {
      lock.release();
    }
  } finally {
    await client.logout();
  }
}

/** Raw messages in a folder with the given Message-ID, parsed. */
async function findMail(mailbox: string, messageId: string) {
  return withImap(mailbox, async (client) => {
    const uids = (await client.search({ header: { 'message-id': messageId } }, { uid: true })) || [];
    const found = [];
    for (const uid of uids) {
      const message = await client.fetchOne(String(uid), { source: true }, { uid: true });
      if (message && message.source) found.push(await simpleParser(message.source));
    }
    return found;
  });
}

async function customerCase() {
  const received = (await services.messages.receive({
    messageId: `${randomUUID()}@customer.example`,
    inReplyTo: null,
    references: ['earlier@customer.example'],
    from: { address: MAILBOX, name: 'Casey' },
    to: [MAILBOX],
    subject: 'Can I export my workouts?',
    text: 'Is there a CSV export?',
    sentAt: new Date(),
  }))!;
  return received;
}

async function proposeAndApprove(caseId: string, type: 'mail.send' | 'mail.draft'): Promise<Action> {
  const action = await services.actions.propose({
    caseId,
    agentId: 'clarifier',
    type,
    target: { to: MAILBOX },
    payload: { subject: 'Re: Can I export my workouts?', body: 'Which period should the export cover?' },
    reason: 'The period is missing.',
  });
  if (action.status === 'queued') await services.actions.decide(action.id, { revision: action.revision, approve: true, by: { type: 'human', id: 'approver' } });
  await services.execution.drain();
  return services.actions.get(action.id);
}

test('an approved mail is sent over SMTP, threaded into the customer\'s conversation, and filed with the case', async () => {
  const { case: opened, message: incoming } = await customerCase();
  const action = await proposeAndApprove(opened.id, 'mail.send');
  assert.equal(action.status, 'executed', action.execution?.error ?? '');
  const messageId = `action-${action.id}@trimtab.test`;
  assert.deepEqual(action.execution?.result, {
    summary: `Mail to ${MAILBOX}: Re: Can I export my workouts? [TT-${opened.number}]`,
    messageId,
    sent: true,
  });

  const [delivered] = await findMail('INBOX', messageId);
  assert.ok(delivered, 'the mail arrived');
  assert.equal(delivered.subject, `Re: Can I export my workouts? [TT-${opened.number}]`);
  assert.equal(delivered.inReplyTo, `<${incoming.messageId}>`);
  assert.deepEqual(delivered.references, ['<earlier@customer.example>', `<${incoming.messageId}>`]);
  assert.equal(delivered.from?.value[0]?.name, 'Trimtab Support');

  const conversation = await services.messages.ofCase(opened.id);
  assert.deepEqual(
    conversation.map((m) => [m.direction, m.messageId]),
    [
      ['in', incoming.messageId],
      ['out', messageId],
    ],
  );
  const sentEntry = (await api.auditEntries()).find((e) => e.eventType === 'message.sent');
  assert.deepEqual([sentEntry?.actor, sentEntry?.caseId], [{ type: 'system', id: 'executor' }, opened.id]);
  assert.ok(!JSON.stringify(sentEntry?.payload).includes('Which period'), 'the body stays out of the audit log');
});

test('a retried execution does not send the mail a second time', async () => {
  const { case: opened } = await customerCase();
  const action = await proposeAndApprove(opened.id, 'mail.send');
  await context.pool.query(
    `UPDATE actions SET status = 'executing', execution_started_at = now() - interval '1 hour', execution_finished_at = NULL WHERE id = $1`,
    [action.id],
  );
  await services.execution.drain();
  const retried = await services.actions.get(action.id);
  assert.equal(retried.status, 'executed');
  assert.match(String(retried.execution?.result?.summary), /\(sent before a retry\)$/);
  assert.equal((await findMail('INBOX', `action-${action.id}@trimtab.test`)).length, 1);
});

test('a draft is saved in the Drafts folder and not sent', async () => {
  const { case: opened } = await customerCase();
  const action = await proposeAndApprove(opened.id, 'mail.draft');
  assert.equal(action.status, 'executed', action.execution?.error ?? '');
  const messageId = `action-${action.id}@trimtab.test`;
  assert.equal((await findMail('Drafts', messageId)).length, 1);
  assert.equal((await findMail('INBOX', messageId)).length, 0);
  assert.equal((await services.messages.ofCase(opened.id)).filter((m) => m.direction === 'out').length, 0);

  // Undoing it deletes the draft (ADR 0017); a second try finds nothing left to delete.
  const undo = await services.undo.undo(action.id, 'Wrong period.', { type: 'human', id: 'approver' });
  await services.execution.drain();
  const undone = await services.actions.get(undo.id);
  assert.deepEqual([undone.status, undone.execution?.result?.summary], ['executed', `Deleted the draft to ${MAILBOX}`]);
  assert.equal((await findMail('Drafts', messageId)).length, 0);
  const again = await services.actions.catalog.connectorFor('mail.draft.undo').compensate?.(action, {} as never, undone);
  assert.equal(again?.summary, `The draft to ${MAILBOX} was deleted already`);
});

test('the customer\'s answer to Trimtab\'s mail finds its case through the watcher', async () => {
  const watcher = new ImapMailWatcher(IMAP, async (message) => ((await services.messages.receive(message)) === null ? 'known' : 'new'), {
    pollMs: 60_000,
    onError: (e) => assert.fail(String(e)),
  });
  // The test mailbox outlives the database resets between tests, and case numbers restart with
  // them; import the earlier tests' mail first, so it can't be mistaken for this case's.
  await watcher.pollOnce();
  const casesBefore = (await services.cases.list()).length;

  const { case: opened } = await customerCase();
  const action = await proposeAndApprove(opened.id, 'mail.send');
  assert.equal(await watcher.pollOnce(), 0, "Trimtab's own mail is already filed, so it imports as nothing new");

  await withImap('INBOX', (client) =>
    client.append(
      'INBOX',
      Buffer.from(
        [
          `Message-ID: <${randomUUID()}@customer.example>`,
          `In-Reply-To: <action-${action.id}@trimtab.test>`,
          `From: Casey <${MAILBOX}>`,
          `To: ${MAILBOX}`,
          'Subject: Re: Re: Can I export my workouts?',
          'Content-Type: text/plain; charset=utf-8',
          '',
          'All of 2026, please.',
        ].join('\r\n'),
      ),
    ),
  );
  assert.equal(await watcher.pollOnce(), 1);
  const conversation = await services.messages.ofCase(opened.id);
  assert.deepEqual(
    conversation.map((m) => m.direction),
    ['in', 'out', 'in'],
  );
  assert.equal(conversation.at(-1)?.text, 'All of 2026, please.');
  assert.equal((await services.cases.list()).length, casesBefore + 1, 'the answer opened no new case');
});

test('undoing a sent mail sends a retraction in the same thread, once, and files it with the case', async () => {
  const { case: opened } = await customerCase();
  const sent = await proposeAndApprove(opened.id, 'mail.send');
  const undo = await services.undo.undo(sent.id, 'Sent to the wrong customer.', { type: 'human', id: 'approver' }, { body: 'Please ignore our last mail.' });
  if (undo.status === 'queued') await services.actions.decide(undo.id, { revision: undo.revision, approve: true, by: { type: 'human', id: 'second-approver' } });
  await interruptCompletion(context.pool, services, undo.id);
  await services.execution.drain();
  const retracted = await services.actions.get(undo.id);
  assert.equal(retracted.status, 'executed', retracted.execution?.error ?? '');
  assert.match(String(retracted.execution?.result?.summary), new RegExp(`^Retracted the mail to ${MAILBOX}: `));

  const [delivered] = await findMail('INBOX', `action-${undo.id}@trimtab.test`);
  assert.ok(delivered, 'the retraction arrived');
  assert.equal(delivered.subject, `Re: Can I export my workouts? [TT-${opened.number}]`);
  assert.equal(delivered.inReplyTo, `<action-${sent.id}@trimtab.test>`, 'answers the mail it retracts');
  assert.equal(delivered.text?.trim(), 'Please ignore our last mail.');

  const again = await services.actions.catalog.connectorFor('mail.send.undo').compensate?.(sent, await contextOf(opened.id), retracted);
  assert.match(String(again?.summary), /\(sent before a retry\)$/);
  assert.equal((await findMail('INBOX', `action-${undo.id}@trimtab.test`)).length, 1);
  assert.deepEqual(
    (await services.messages.ofCase(opened.id)).filter((m) => m.direction === 'out').map((m) => m.messageId),
    [`action-${sent.id}@trimtab.test`, `action-${undo.id}@trimtab.test`],
  );
});

/** What the executor gives a connector, enough to check a retried retraction. */
async function contextOf(caseId: string) {
  const opened = await services.cases.get(caseId);
  return {
    case: { id: caseId, reference: `TT-${opened.number}`, messages: () => services.messages.ofCase(caseId) },
    recordInOutbox: async () => undefined,
    recordSentMessage: async () => undefined,
    recordPullRequest: async () => undefined,
  };
}
