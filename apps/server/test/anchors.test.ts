import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { GENESIS_HASH, sealEntry, type AuditAnchor, type ChainStatus } from '@trimtab/core';
import { createServices, FileAnchorSink, MemoryAnchorSink, type Services } from '../src/services/index.ts';
import { apiClient, useTestApp, fixedPolicy } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
let anchors: MemoryAnchorSink;
let services: Services;

beforeEach(async () => {
  anchors = new MemoryAnchorSink();
  services = createServices(context.pool, fixedPolicy(context.policy), { anchors });
  const token = await api.registerAgent('clarifier');
  const opened = await api.openCase();
  await api.propose(token, opened.id);
});

const tempDirs: string[] = [];
after(async () => {
  for (const dir of tempDirs) await rm(dir, { recursive: true, force: true });
});

async function bypassTrigger(sql: string, params: unknown[] = []): Promise<void> {
  await context.pool.query('ALTER TABLE audit_entries DISABLE TRIGGER USER');
  try {
    await context.pool.query(sql, params);
  } finally {
    await context.pool.query('ALTER TABLE audit_entries ENABLE TRIGGER USER');
  }
}

function broken(status: ChainStatus): { seq: number; reason: string } {
  assert.equal(status.ok, false, JSON.stringify(status));
  return status as { seq: number; reason: string };
}

test('anchoring records the newest entry, once', async () => {
  const head = (await api.auditEntries()).at(-1)!;
  const anchor = await services.audit.anchorNow();
  assert.deepEqual([anchor?.seq, anchor?.hash], [head.seq, head.hash]);
  assert.equal(await services.audit.anchorNow(), null, 'nothing new, no second anchor');

  const status = await services.audit.verify();
  assert.equal(status.ok, true);
  assert.deepEqual(status.ok && [status.anchorsChecked, status.latestAnchor?.seq], [1, head.seq]);
});

test('without anchors the log still verifies, and says so', async () => {
  const status = await services.audit.verify();
  assert.equal(status.ok, true);
  assert.equal(status.ok && status.latestAnchor, null);
});

test('cutting off the newest entries is detected through the anchor', async () => {
  const anchor = (await services.audit.anchorNow())!;
  await bypassTrigger('DELETE FROM audit_entries WHERE seq > $1', [anchor.seq - 2]);

  const plainChain = await context.services.audit.verify(); // no anchors: the shortened chain looks fine
  assert.equal(plainChain.ok, true);

  const { seq, reason } = broken(await services.audit.verify());
  assert.equal(seq, anchor.seq);
  assert.match(reason, new RegExp(`^the log ends at entry ${anchor.seq - 2}, but entry ${anchor.seq} was anchored on .*: the newest entries are missing$`));
});

test('an edited and completely re-hashed log is detected through the anchor', async () => {
  const anchor = (await services.audit.anchorNow())!;
  const entries = await api.auditEntries();

  // Rewrite history: change one entry and recompute every hash after it, so the chain itself verifies.
  let prevHash = GENESIS_HASH;
  await context.pool.query('ALTER TABLE audit_entries DISABLE TRIGGER USER');
  try {
    for (const entry of entries) {
      const content = entry.eventType === 'action.proposed' ? { ...entry, payload: { ...entry.payload, reason: 'harmless' } } : entry;
      const sealed = sealEntry(content, prevHash);
      await context.pool.query('UPDATE audit_entries SET payload = $2, prev_hash = $3, hash = $4 WHERE seq = $1', [
        sealed.seq,
        JSON.stringify(sealed.payload),
        sealed.prevHash,
        sealed.hash,
      ]);
      prevHash = sealed.hash;
    }
  } finally {
    await context.pool.query('ALTER TABLE audit_entries ENABLE TRIGGER USER');
  }

  assert.equal((await context.services.audit.verify()).ok, true, 'the rewritten chain is internally consistent');
  const { seq, reason } = broken(await services.audit.verify());
  assert.equal(seq, anchor.seq);
  assert.match(reason, /the entry differs from its anchor of .*: the log was rewritten$/);
});

test('a broken chain is never anchored', async () => {
  const first = (await services.audit.anchorNow())!;
  await api.openCase('After the anchor');
  await bypassTrigger(`UPDATE audit_entries SET payload = '{"title":"forged"}' WHERE seq = $1`, [first.seq + 1]);

  await assert.rejects(services.audit.anchorNow(), (error: Error) => error.name === 'ConflictError' && /Refusing to anchor/.test(error.message));
  assert.deepEqual(
    (await anchors.readAll()).map((a) => a.seq),
    [first.seq],
  );
});

test('the file sink appends one JSON line per anchor and refuses a damaged file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trimtab-anchors-'));
  tempDirs.push(dir);
  const sink = new FileAnchorSink(join(dir, 'nested', 'anchors.jsonl'));
  assert.deepEqual(await sink.readAll(), [], 'a missing file means no anchors');

  const withFile = createServices(context.pool, fixedPolicy(context.policy), { anchors: sink });
  const anchor = (await withFile.audit.anchorNow())!;
  const lines = (await readFile(sink.location, 'utf8')).trim().split('\n');
  assert.deepEqual(lines.map((line) => JSON.parse(line) as AuditAnchor), [anchor]);

  await writeFile(sink.location, `${lines[0]}\nnot json\n`, 'utf8');
  await assert.rejects(sink.readAll(), /line 2: not a valid anchor/);
});

test('admins can anchor on demand over the API; the verify endpoint reports the anchor', async () => {
  // The shared test app keeps its anchors in memory; anchoring there is what the console's button does.
  const res = await api.inject({ method: 'POST', url: '/api/audit/anchor' });
  assert.equal(res.statusCode, 200, res.body);
  const { anchor } = res.json<{ anchor: AuditAnchor }>();
  const status = (await api.inject({ method: 'GET', url: '/api/audit/verify' }, 'auditor')).json<ChainStatus>();
  assert.equal(status.ok && status.latestAnchor?.seq, anchor.seq);
  assert.equal((await api.inject({ method: 'POST', url: '/api/audit/anchor' }, 'approver')).statusCode, 403);
});

test('ten viewers share a check and scheduled full verification catches older edits', async (t) => {
  const reads = t.mock.method(anchors, 'readAll');
  const results = await Promise.all(Array.from({ length: 10 }, () => services.audit.status()));
  assert.equal(reads.mock.callCount(), 1);
  assert.equal(results[0]?.state, 'current');
  await api.openCase();
  await services.audit.refresh();
  const status = await services.audit.status();
  assert.equal(status.fullAt, results[0]?.fullAt);
  assert.equal(status.chain?.checked, (await api.auditEntries()).length);
  await bypassTrigger("UPDATE audit_entries SET payload = '{\"changed\":true}' WHERE seq = 1");
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3_601_000 });
  assert.equal((await services.audit.status()).state, 'stale');
  await services.audit.refresh();
  assert.equal((await services.audit.status()).state, 'broken');
});

test('failed anchor reads leave an unavailable status and manual verification can recover', async (t) => {
  t.mock.method(anchors, 'readAll', async () => { throw new Error('offline'); }, { times: 1 });
  assert.equal((await services.audit.status()).state, 'unavailable');
  assert.equal((await services.audit.verify()).ok, true);
  assert.equal((await services.audit.status()).state, 'current');
});

test('new audit payloads omit recognized credentials before sealing', async () => {
  const secret = 'tt_' + 'z'.repeat(43);
  await api.inject({ method: 'POST', url: '/api/cases', payload: { title: 'Request ' + secret, source: 'mail' } }, 'admin');
  const log = JSON.stringify(await api.auditEntries());
  assert.equal(log.includes(secret), false);
  assert.ok(log.includes('REDACTED'));
  assert.ok((await services.audit.verify()).ok);
});

test('liveness and guarded readiness distinguish an unanchored installation', async () => {
  assert.equal((await api.inject({ method: 'GET', url: '/api/health' }, 'anonymous')).statusCode, 200);
  assert.equal((await api.inject({ method: 'GET', url: '/api/ready' }, 'anonymous')).statusCode, 401);
  assert.equal((await services.readiness()).ready, false);
  await services.audit.anchorNow();
  await services.audit.verify();
  assert.equal((await services.readiness()).ready, true);
});
