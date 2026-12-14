import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, beforeEach, test } from 'node:test';
import type { Action } from '@trimtab/core';
import type { IncomingMessage } from '@trimtab/db';
import { makeFollowupsDue } from '@trimtab/db/testing';
import { ImapFlow } from 'imapflow';
import { ImapMailWatcher } from '../src/mail/imap-watcher.ts';
import { deliverMail } from '../src/mail/deliver.ts';
import { SmtpMailer, type Mailer, type SystemMail } from '../src/mail/mailer.ts';
import { createServices, DEFAULT_NOTIFICATION_OPTIONS, ownWords, readDecision, type Services } from '../src/services/index.ts';
import { apiClient, TEST_SETUP, useTestApp, fixedPolicy } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const TRIMTAB = 'support@trimtab.test';
const APPROVER_MAIL = 'approver@trimtab.test';

/** Captures mail instead of sending it, and can pass it on to a real mailer. */
class CapturingMailer implements Mailer {
  readonly from = { address: TRIMTAB, name: 'Trimtab' };
  readonly sent: SystemMail[] = [];
  readonly #next: Mailer | null;
  constructor(next: Mailer | null = null) {
    this.#next = next;
  }
  async send(mail: SystemMail): Promise<void> {
    this.sent.push(mail);
    await this.#next?.send(mail);
  }
  close(): void {
    this.#next?.close();
  }
}

let mailer: CapturingMailer;
let services: Services;
let caseId: string;

beforeEach(async () => {
  mailer = new CapturingMailer();
  services = createServices(context.pool, fixedPolicy(context.policy), {
    notifications: { ...DEFAULT_NOTIFICATION_OPTIONS, mailer, onError: (e) => assert.fail(String(e)) },
  });
  await services.users.setContact('approver', { email: APPROVER_MAIL, notifyByEmail: true }, TEST_SETUP);
  await api.registerAgent('clarifier');
  caseId = (await api.openCase()).id;
});

async function proposeQueued(type = 'mail.send'): Promise<Action> {
  const action = await services.actions.propose({ ...api.actionBody(caseId, { type }), agentId: 'clarifier' } as never);
  await services.approvals.settled(); // notifications go out in the background
  return action;
}

test('other action types are described field by field, not as JSON', async () => {
  await api.registerAgent('release');
  await services.actions.propose({
    caseId,
    agentId: 'release',
    type: 'pr.merge',
    target: { repo: 'acme/app', pr: 7, base: 'main', headSha: 'a'.repeat(40) },
    payload: { method: 'squash' },
    reason: 'Reviewed and green.',
  });
  await services.approvals.settled();
  const text = mailer.sent.at(-1)!.text;
  assert.match(text, /--- What it would do ---\nTarget\npr: 7\nbase: main\nrepo: acme\/app\nheadSha: a{40}\n\nPayload\nmethod: squash\n---/);
});

function codeOf(mail: SystemMail | undefined): string {
  const code = /\[Trimtab approval ([A-Z0-9]{4}-[A-Z0-9]{4})\]/.exec(mail?.subject ?? '')?.[1];
  assert.ok(code, `no code in "${mail?.subject}"`);
  return code;
}

function reply(code: string, text: string, from = APPROVER_MAIL): IncomingMessage {
  return {
    messageId: `${randomUUID()}@mail.example`,
    inReplyTo: null,
    references: [],
    from: { address: from, name: null },
    to: [TRIMTAB],
    subject: `Re: [Trimtab approval ${code}] mail.send for TT-1`,
    text,
    sentAt: new Date(),
  };
}

async function auditOf(eventType: string) {
  return (await api.auditEntries()).filter((e) => e.eventType === eventType);
}

test('approvers who want mail are notified of a queued action with a one-time code', async () => {
  await services.users.setContact('admin', { email: 'admin@trimtab.test', notifyByEmail: false }, TEST_SETUP);
  const action = await proposeQueued();
  assert.deepEqual(
    mailer.sent.map((m) => m.to),
    [APPROVER_MAIL],
    'only approvers with an address who turned notifications on',
  );
  const [mail] = mailer.sent;
  assert.match(mail!.subject, /^\[Trimtab approval [A-Z0-9]{4}-[A-Z0-9]{4}\] mail\.send for TT-\d+$/);
  assert.match(mail!.text, /Agent clarifier wants to mail\.send/);
  assert.match(mail!.text, /Subject: A question about your request/);
  assert.match(mail!.text, /Reply to this mail with APPROVE or REJECT/);
  assert.match(mail!.text, new RegExp(`/#/cases/${caseId}`));

  const requested = await auditOf('approval.requested');
  assert.deepEqual([requested[0]?.subject.id, requested[0]?.payload.userId, requested[0]?.payload.channel], [action.id, 'approver', 'email']);
  const stored = await context.pool.query<{ code_hash: string }>('SELECT code_hash FROM approval_requests');
  assert.notEqual(stored.rows[0]?.code_hash, codeOf(mail), 'only the hash of the code is stored');
});

test('actions the policy decides on its own notify nobody', async () => {
  await proposeQueued('ticket.create');
  assert.equal(mailer.sent.length, 0);
});

test('replying APPROVE with a comment approves, recorded as an email decision', async () => {
  const action = await proposeQueued();
  const answer = reply(codeOf(mailer.sent[0]), 'Approve. Looks fine to me.\n\n-- \nSent from my phone');
  assert.equal(await services.approvals.handleReply(answer), true);

  const decided = await services.actions.get(action.id);
  assert.equal(decided.status, 'approved');
  assert.deepEqual(decided.decision?.by, { type: 'human', id: 'approver' });
  assert.equal(decided.decision?.comment, 'Looks fine to me. -- Sent from my phone');
  const approved = (await auditOf('action.approved')).at(-1);
  assert.deepEqual(approved?.payload, {
    revision: 1,
    comment: 'Looks fine to me. -- Sent from my phone',
    tier: 'T2',
    channel: 'email',
    viaMessageId: answer.messageId,
  });
  assert.equal(mailer.sent.at(-1)?.to, APPROVER_MAIL);
  assert.match(mailer.sent.at(-1)!.text, /^Approved: mail\.send/);
  assert.doesNotMatch(mailer.sent.at(-1)!.subject, /approval [A-Z0-9]{4}-/, 'the confirmation carries no code');
});

test('REJECT is read from the reply\'s own words, not from the quoted notification', async () => {
  const action = await proposeQueued();
  const text = 'reject\n\nNot this week, please.\n\nOn Tue, 24 Nov 2026 at 10:00, Trimtab wrote:\n> APPROVE or REJECT as the first word';
  await services.approvals.handleReply(reply(codeOf(mailer.sent[0]), text));
  const decided = await services.actions.get(action.id);
  assert.deepEqual([decided.status, decided.decision?.comment], ['rejected', 'Not this week, please.']);
});

test('a reply from another address is refused without an answer to the sender', async () => {
  const action = await proposeQueued();
  const before = mailer.sent.length;
  assert.equal(await services.approvals.handleReply(reply(codeOf(mailer.sent[0]), 'approve', 'attacker@evil.example')), true);
  assert.equal((await services.actions.get(action.id)).status, 'queued');
  assert.equal(mailer.sent.length, before, 'nothing is sent to an unknown sender');
  const refused = (await auditOf('approval.reply_refused')).at(-1);
  assert.deepEqual([refused?.payload.from, refused?.payload.reason], ['attacker@evil.example', 'the sender is not the approver this code was sent to']);
});

test('a code works once; unclear replies and unknown codes decide nothing', async () => {
  const action = await proposeQueued();
  const code = codeOf(mailer.sent[0]);
  await services.approvals.handleReply(reply(code, 'Maybe later?'));
  assert.equal((await services.actions.get(action.id)).status, 'queued');
  assert.match(mailer.sent.at(-1)!.text, /Not decided: the reply does not start with APPROVE or REJECT/);

  await services.approvals.handleReply(reply(code, 'approve'));
  await services.approvals.handleReply(reply(code, 'reject'));
  assert.equal((await services.actions.get(action.id)).status, 'approved', 'the second reply changes nothing');
  assert.equal((await auditOf('approval.reply_refused')).at(-1)?.payload.reason, 'this code was used already');

  await services.approvals.handleReply(reply('ABCD-EFGH', 'approve'));
  assert.equal((await auditOf('approval.reply_refused')).at(-1)?.payload.reason, 'unknown code');
});

test('expired codes are refused', async () => {
  const action = await proposeQueued();
  await context.pool.query(`UPDATE approval_requests SET expires_at = now() - interval '1 minute'`);
  await services.approvals.handleReply(reply(codeOf(mailer.sent[0]), 'approve'));
  assert.equal((await services.actions.get(action.id)).status, 'queued');
  assert.equal((await auditOf('approval.reply_refused')).at(-1)?.payload.reason, 'this code has expired');
});

test('T3 actions get a notice without a code: they are decided in the console', async () => {
  await proposeQueued('crm.contact.update'); // no rule covers it: the fallback rates it T3
  const [notice] = mailer.sent;
  assert.match(notice!.subject, /^\[Trimtab\] T3 action waits for you in the console/);
  assert.doesNotMatch(notice!.subject, /approval [A-Z0-9]{4}-/);
  assert.equal((await context.pool.query('SELECT 1 FROM approval_requests')).rowCount, 0);
});

test('Trimtab\'s own mail coming back is dropped; other mail is left for the conversation', async () => {
  await proposeQueued();
  const notification = mailer.sent[0]!;
  const copy: IncomingMessage = { ...reply(codeOf(notification), notification.text, TRIMTAB), messageId: notification.messageId };
  assert.equal(await services.approvals.handleReply(copy), true);
  assert.equal(await services.approvals.handleReply(reply('ABCD-EFGH', 'approve', TRIMTAB)), true);
  assert.equal((await auditOf('approval.reply_refused')).length, 0, 'own mail is not even treated as an attempt');

  const customerMail = { ...reply('XXXX-XXXX', 'Hello'), subject: 'Question about my plan' };
  assert.equal(await services.approvals.handleReply(customerMail), false);
});

test('reply parsing', () => {
  assert.equal(ownWords('Yes\nthanks\n\nAm 24.11.2026 schrieb Trimtab:\n> quote'), 'Yes\nthanks');
  assert.equal(ownWords('ok\n-----Original Message-----\nFrom: x'), 'ok');
  assert.deepEqual(readDecision('APPROVED!'), { approve: true, comment: null });
  assert.deepEqual(readDecision('No: wrong customer'), { approve: false, comment: 'wrong customer' });
  assert.equal(readDecision('Please approve'), null, 'the first word decides');
  assert.equal(readDecision('> approve'), null, 'quoted text never decides');
});

test('people set their own address; admins can set anyone\'s', async () => {
  const self = await api.inject({ method: 'POST', url: '/api/auth/contact', payload: { email: 'Auditor@Trimtab.test', notifyByEmail: true } }, 'auditor');
  assert.equal(self.statusCode, 200, self.body);
  assert.deepEqual([self.json().email, self.json().notifyByEmail], ['auditor@trimtab.test', true]);

  const byAdmin = await api.inject({ method: 'POST', url: '/api/users/auditor/contact', payload: { email: null, notifyByEmail: true } });
  assert.deepEqual([byAdmin.json().email, byAdmin.json().notifyByEmail], [null, false], 'no address, no notifications');
  assert.equal((await api.inject({ method: 'POST', url: '/api/users/admin/contact', payload: { email: 'x@y.z', notifyByEmail: false } }, 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'POST', url: '/api/auth/contact', payload: { email: 'nope', notifyByEmail: true } }, 'auditor')).statusCode, 400);
  const taken = await api.inject({ method: 'POST', url: '/api/auth/contact', payload: { email: APPROVER_MAIL, notifyByEmail: true } }, 'auditor');
  assert.equal(taken.statusCode, 409);
});

test('end to end over GreenMail: the notification is sent over SMTP, the reply arrives over IMAP and decides', async () => {
  const smtp = new SmtpMailer({ host: '127.0.0.1', port: 3025, secure: false }, { address: TRIMTAB, name: 'Trimtab' });
  after(() => smtp.close());
  const sending = new CapturingMailer(smtp);
  const live = createServices(context.pool, fixedPolicy(context.policy), {
    notifications: { ...DEFAULT_NOTIFICATION_OPTIONS, mailer: sending, onError: (e) => assert.fail(String(e)) },
  });
  const imap = { host: '127.0.0.1', port: 3143, secure: false, user: 'support', password: 'support', mailbox: 'INBOX' };
  const watcher = new ImapMailWatcher(imap, deliverMail(live, true), { pollMs: 60_000, onError: (e) => assert.fail(String(e)) });
  await watcher.pollOnce(); // earlier tests' mail

  const action = await live.actions.propose({ ...api.actionBody(caseId), agentId: 'clarifier' } as never);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const code = codeOf(sending.sent[0]);

  // The approver answers from their own mailbox to Trimtab's.
  const client = new ImapFlow({ host: '127.0.0.1', port: 3143, secure: false, auth: { user: 'support', pass: 'support' }, logger: false });
  await client.connect();
  await client.append(
    'INBOX',
    Buffer.from(
      [
        `Message-ID: <${randomUUID()}@approver.example>`,
        `In-Reply-To: <${sending.sent[0]!.messageId}>`,
        `From: Approver <${APPROVER_MAIL}>`,
        `To: ${TRIMTAB}`,
        `Subject: Re: [Trimtab approval ${code}] mail.send for TT-1`,
        'Content-Type: text/plain; charset=utf-8',
        '',
        'Approve - good question to ask.',
        '',
        '> Reply to this mail with APPROVE or REJECT',
      ].join('\r\n'),
    ),
  );
  await client.logout();

  await watcher.pollOnce();
  const decided = await live.actions.get(action.id);
  assert.deepEqual([decided.status, decided.decision?.comment], ['approved', 'good question to ask.']);
  assert.equal((await live.messages.ofCase(caseId)).length, 0, 'the reply is not filed as customer mail');
  assert.equal((await api.verify()).ok, true);
});

test('a mailbox for approvals only leaves other mail unread and opens no case', async () => {
  const imap = { host: '127.0.0.1', port: 3143, secure: false, user: 'support', password: 'support', mailbox: 'INBOX' };
  const watcher = new ImapMailWatcher(imap, deliverMail(context.services, false), { pollMs: 60_000, onError: (e) => assert.fail(String(e)) });
  await watcher.pollOnce(); // earlier tests' mail
  const casesBefore = (await context.services.cases.list()).length;

  const client = new ImapFlow({ host: '127.0.0.1', port: 3143, secure: false, auth: { user: 'support', pass: 'support' }, logger: false });
  await client.connect();
  const messageId = `${randomUUID()}@colleague.example`;
  await client.append(
    'INBOX',
    Buffer.from([`Message-ID: <${messageId}>`, 'From: colleague@example.com', `To: ${TRIMTAB}`, 'Subject: Lunch?', '', 'Shall we?'].join('\r\n')),
  );

  assert.equal(await watcher.pollOnce(), 0);
  assert.equal(await watcher.pollOnce(), 0, 'it is not fetched again');
  assert.equal((await context.services.cases.list()).length, casesBefore, 'no case was opened');
  const lock = await client.getMailboxLock('INBOX');
  try {
    const [found] = (await client.search({ header: { 'message-id': messageId } }, { uid: true })) || [];
    assert.ok(found, 'the mail is still in the mailbox');
    const fetched = await client.fetchOne(String(found), { flags: true }, { uid: true });
    assert.ok(fetched && fetched.flags, 'its flags can be read');
    assert.equal(fetched.flags.has('\\Seen'), false, 'and still unread for the people who share it');
  } finally {
    lock.release();
    await client.logout();
  }
});

test('amending a queued action invalidates previously emailed approval codes so old replies cannot approve edited content', async () => {
  const action = await proposeQueued();
  const code = codeOf(mailer.sent[0]);

  await services.actions.amend(action.id, {
    payload: { subject: 'Edited subject', body: 'Edited body that the email recipient never saw' },
    by: { type: 'human', id: 'admin' },
    comment: 'Changed wording',
  });

  await services.approvals.handleReply(reply(code, 'APPROVE'));
  const stillQueued = await services.actions.get(action.id);
  assert.equal(stillQueued.status, 'queued', 'the outdated email code must not approve the amended action');
  const refused = await auditOf('approval.reply_refused');
  assert.equal(refused.length, 1);
});

test('a failed notice retries for that recipient without executing the queued action', async t => {
  const failures: unknown[] = [];
  services = createServices(context.pool, fixedPolicy(context.policy), {
    notifications: { ...DEFAULT_NOTIFICATION_OPTIONS, mailer, onError: error => failures.push(error) },
  });
  t.mock.method(mailer, 'send', async () => { throw new Error('offline'); }, { times: 1 });
  const queued = await proposeQueued();
  assert.equal(failures.length, 1);
  assert.equal(mailer.sent.length, 0);
  assert.equal((await services.readiness()).metrics.failedNotices, 1);
  await makeFollowupsDue(context.pool);
  await services.execution.retryFollowups();
  await services.execution.retryFollowups();
  assert.equal(mailer.sent.length, 1);
  assert.equal((await services.readiness()).metrics.failedNotices, 0);
  assert.equal((await services.actions.get(queued.id)).status, 'queued');
  assert.equal((await api.auditEntries()).at(-1)?.eventType, 'followup.recovered');
});

test('approval retries stop after five failures and leave a visible warning', async t => {
  const errors: unknown[] = [];
  services = createServices(context.pool, fixedPolicy(context.policy), {
    notifications: { ...DEFAULT_NOTIFICATION_OPTIONS, mailer, onError: error => errors.push(error) },
  });
  t.mock.method(mailer, 'send', async () => { throw new Error('offline'); });
  const action = await proposeQueued();
  for (let i = 0; i < 6; i++) {
    await makeFollowupsDue(context.pool);
    await services.execution.retryFollowups();
  }
  assert.equal(errors.length, 5);
  assert.equal((await services.readiness()).metrics.failedNotices, 1);
  assert.equal((await services.actions.get(action.id)).status, 'queued');
  assert.equal((await auditOf('followup.failed')).length, 5);
});

test('a recipient who opted out while a notice was pending receives no retry', async t => {
  const errors: unknown[] = [];
  services = createServices(context.pool, fixedPolicy(context.policy), {
    notifications: { ...DEFAULT_NOTIFICATION_OPTIONS, mailer, onError: error => errors.push(error) },
  });
  t.mock.method(mailer, 'send', async () => { throw new Error('offline'); }, { times: 1 });
  await proposeQueued();
  await services.users.setContact('approver', { email: APPROVER_MAIL, notifyByEmail: false }, TEST_SETUP);
  await makeFollowupsDue(context.pool);
  await services.execution.retryFollowups();
  assert.equal(errors.length, 1);
  assert.equal(mailer.sent.length, 0);
  assert.equal((await services.readiness()).metrics.failedNotices, 0);
  assert.equal((await auditOf('followup.obsolete')).length, 1);
});
