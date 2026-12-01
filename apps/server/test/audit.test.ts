import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Action, AuditEntry } from '@trimtab/core';
import { seedDemo } from '../src/demo.ts';
import { createServices } from '../src/services/index.ts';
import { apiClient, useTestApp, fixedPolicy } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
let token: string;

beforeEach(async () => {
  token = await api.registerAgent('clarifier');
});

test('the audit log can be filtered by case and paged', async () => {
  const first = await api.openCase('A');
  const second = await api.openCase('B');
  await api.propose(token, first.id);

  const byCase = await api.inject({ method: 'GET', url: `/api/audit?caseId=${first.id}` });
  assert.deepEqual(
    byCase.json<{ entries: AuditEntry[] }>().entries.map((e) => e.eventType),
    ['case.opened', 'action.proposed', 'action.evaluated'],
  );

  const firstOpened = (await api.auditEntries()).find((e) => e.subject.id === first.id)!;
  const page = await api.inject({ method: 'GET', url: `/api/audit?afterSeq=${firstOpened.seq}&limit=1` });
  const body = page.json<{ entries: AuditEntry[]; nextAfterSeq: number }>();
  assert.deepEqual(body.entries.map((e) => e.subject.id), [second.id]);
  assert.equal(body.nextAfterSeq, firstOpened.seq + 1);

  // Reverse paging (newest first) + eventType and actorId filtering.
  const desc = await api.inject({ method: 'GET', url: '/api/audit?order=desc&limit=2' });
  const descBody = desc.json<{ entries: AuditEntry[]; nextBeforeSeq?: number }>();
  assert.equal(descBody.entries.length, 2);
  assert.ok(descBody.entries[0]!.seq > descBody.entries[1]!.seq);
  assert.equal(descBody.nextBeforeSeq, descBody.entries[1]!.seq);

  const older = await api.inject({ method: 'GET', url: `/api/audit?order=desc&beforeSeq=${descBody.nextBeforeSeq}&limit=2` });
  const olderBody = older.json<{ entries: AuditEntry[] }>();
  assert.ok(olderBody.entries.every((e) => e.seq < descBody.nextBeforeSeq!));

  const filtered = await api.inject({ method: 'GET', url: '/api/audit?eventType=action.proposed&actorId=clarifier' });
  assert.equal(filtered.json<{ entries: AuditEntry[] }>().entries.length, 1);
});

test('verify reports the whole chain', async () => {
  const opened = await api.openCase();
  await api.propose(token, opened.id);
  const entries = await api.auditEntries();
  assert.deepEqual(await api.verify(), {
    ok: true,
    checked: entries.length,
    lastSeq: entries.length,
    lastHash: entries.at(-1)?.hash,
    latestAnchor: null,
    anchorsChecked: 0,
  });
});

test('the database refuses to change or delete audit entries', async () => {
  await assert.rejects(context.pool.query(`UPDATE audit_entries SET payload = '{}'`), /append-only: UPDATE/);
  await assert.rejects(context.pool.query('DELETE FROM audit_entries'), /append-only: DELETE/);
  await assert.rejects(context.pool.query('TRUNCATE audit_entries'), /append-only: TRUNCATE/);
});

test('a change made around the trigger is detected by verify', async () => {
  const opened = await api.openCase();
  await api.propose(token, opened.id);
  const proposed = (await api.auditEntries()).find((e) => e.eventType === 'action.proposed')!;

  await context.pool.query('ALTER TABLE audit_entries DISABLE TRIGGER audit_entries_no_update_delete');
  await context.pool.query(`UPDATE audit_entries SET payload = jsonb_set(payload, '{reason}', '"harmless"') WHERE seq = $1`, [proposed.seq]);
  await context.pool.query('ALTER TABLE audit_entries ENABLE TRIGGER audit_entries_no_update_delete');

  assert.deepEqual(await api.verify(), {
    ok: false,
    checked: proposed.seq - 1,
    seq: proposed.seq,
    reason: 'content does not match its hash',
  });
});

test('parallel proposals still form one unbroken chain', async () => {
  const opened = await api.openCase();
  const before = (await api.auditEntries()).length;
  const count = 25;
  const responses = await Promise.all(
    Array.from({ length: count }, (_, i) => api.proposeRaw(token, api.actionBody(opened.id, { payload: { subject: `Question ${i}`, body: 'Parallel proposal' } }))),
  );
  assert.ok(responses.every((res) => res.statusCode === 201));

  const entries = await api.auditEntries();
  const expected = before + 2 * count;
  assert.deepEqual(
    entries.map((e) => e.seq),
    Array.from({ length: expected }, (_, i) => i + 1),
  );
  const result = await api.verify();
  assert.equal(result.ok, true);
  assert.equal(result.checked, expected);
});

test('the demo seed fits the shipped policy, fills the inbox and keeps the chain intact', async () => {
  // The real default policy, capabilities included: every demo agent must be allowed its demo actions.
  const services = createServices(context.pool, fixedPolicy(context.defaultPolicy));
  const first = await seedDemo(services);
  // Six demo agents, one per role, but clarifier already exists (beforeEach), so the seed adds five.
  assert.deepEqual(first, { agents: 5, cases: 3, actions: 10, queued: 4 });
  const second = await seedDemo(services);
  assert.equal(second.agents, 0);

  const rejected = (await api.inject({ method: 'GET', url: '/api/actions?status=rejected' })).json<Action[]>();
  assert.deepEqual([...new Set(rejected.map((a) => a.type))], ['payment.card.charge'], 'only the payment is refused');

  const inbox = (await api.inject({ method: 'GET', url: '/api/actions?status=queued' })).json<Action[]>();
  assert.deepEqual(
    [...new Set(inbox.map((a) => a.type))].sort(),
    ['crm.contact.update', 'deploy.production', 'mail.send', 'pr.merge'],
  );
  assert.equal((await api.verify()).ok, true);
});
