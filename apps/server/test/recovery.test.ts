import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { promisify } from 'node:util';
import { getAuditHead, Installation, listCases, openCase, recoverySummary, saveSettings } from '@trimtab/db';
import { resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
import { anchorFileFor } from '../src/config.ts';
import { AuditService } from '../src/services/audit-service.ts';
import { FileAnchorSink } from '../src/services/anchor-sinks.ts';
import { bindingOf, SecretBox } from '../src/settings/secret-box.ts';

const by = { type: 'system', id: 'cli' } as const;

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), 'trimtab-recovery-'));
  const db = new Installation(testDatabaseUrl());
  t.after(async () => {
    await db.end();
    await rm(dir, { recursive: true, force: true });
  });
  await resetDatabase(db.pool('default'));
  await db.migrate();
  await db.createTenant({ id: 'second', name: 'Second', by });
  const anchorFile = join(dir, 'anchors.jsonl');
  const key = SecretBox.newKey();
  const box = new SecretBox(Buffer.from(key, 'base64'));
  const backup = join(dir, 'backup');
  for (const id of ['default', 'second']) {
    const pool = db.pool(id);
    await openCase(pool, { title: 'Recovery fixture', openedBy: by });
    const name = 'var:EXAMPLE';
    await saveSettings(pool, [{ key: name, content: {
      kind: 'encrypted', bytes: box.encrypt('private fixture ' + id, bindingOf(id, name)),
    } }], by);
    await new AuditService(pool, new FileAnchorSink(anchorFileFor(anchorFile, id))).anchorNow();
  }
  // Every refusal in this suite must occur before the command tries to invoke Docker.
  const env = { SystemRoot: process.env.SystemRoot, PATH: dir, DATABASE_URL: testDatabaseUrl(),
    TRIMTAB_SECRET_KEY: key, TRIMTAB_ANCHOR_FILE: anchorFile };
  const run = (overrides: NodeJS.ProcessEnv = {}) => promisify(execFile)(process.execPath,
    ['apps/server/src/cli.ts', 'db', 'backup', backup, 'unused'], { windowsHide: true, env: { ...env, ...overrides } });
  return { db, run, dir, anchorFile };
}

test('a pre-project backup still verifies after upgrading unbound work', async t => {
  const { db } = await setup(t);
  const pool = db.pool('default');
  const [item] = await listCases(pool);
  assert.ok(item);
  const { id, title, status } = item;
  const original = createHash('sha256').update('cases').update(JSON.stringify({ id, title, status }))
    .update('\n').update('actions').update('policyVersions').digest('hex');
  assert.equal((await recoverySummary(pool)).workHash, original);
});

test('a backup refuses a missing or stale anchor in the second tenant without changing either audit log', async t => {
  const { db, run, dir, anchorFile } = await setup(t);
  const pool = db.pool('second');
  const original = await getAuditHead(db.pool('default'));
  await openCase(pool, { title: 'Unanchored case', openedBy: by });
  const head = await getAuditHead(pool);
  await assert.rejects(run(), /second.*anchor/i);
  const secondFile = anchorFileFor(anchorFile, 'second');
  await rm(secondFile);
  await assert.rejects(run(), /second.*anchor/i);
  assert.deepEqual(await readdir(dir), ['anchors.jsonl']);
  assert.deepEqual(await getAuditHead(pool), head);
  assert.deepEqual(await getAuditHead(db.pool('default')), original);
});

test('an incorrect independent anchor fails verification even if a later entry matches', async t => {
  const { db, run, anchorFile } = await setup(t);
  const file = anchorFileFor(anchorFile, 'second');
  const head = await getAuditHead(db.pool('second'));
  assert.ok(head);
  const anchoredAt = new Date().toISOString();
  await writeFile(file, [JSON.stringify({ seq: 1, hash: '0'.repeat(64), anchoredAt }), JSON.stringify({ ...head, anchoredAt })].join('\n'));
  await assert.rejects(run(), /second.*entry 1/i);
});

test('offline backup refuses a missing or incorrect settings key and never generates one', async t => {
  const { run, dir } = await setup(t);
  const before = await readdir(dir);
  await assert.rejects(run({ TRIMTAB_SECRET_KEY: '', TRIMTAB_SECRET_KEY_FILE: join(dir, 'missing.key') }), /Restore the settings key/);
  await assert.rejects(run({ TRIMTAB_SECRET_KEY: SecretBox.newKey() }), /default.*decrypt/i);
  assert.deepEqual(await readdir(dir), before);
});

test('an active server keeps exclusive ownership during a backup attempt', async t => {
  const { db, run } = await setup(t);
  await db.acquireOwnership(error => assert.fail(error.message));
  await assert.rejects(run(), /Another server already owns/);
});

test('a remote Docker context cannot receive the archive and a failed backup leaves no files', async t => {
  const { dir, run, db } = await setup(t);
  const before = await readdir(dir);
  await assert.rejects(run({ DOCKER_HOST: 'tcp://unreachable.invalid:1234' }), /local Docker/);
  assert.deepEqual(await readdir(dir), before);
  await db.acquireOwnership(error => assert.fail(error.message));
});

test('rehearsal refuses a restore target and recovery cannot silently skip another tenant', async () => {
  for (const args of [['rehearse', 'backup', 'destination'], ['verify-recovery', 'backup', '--tenant', 'default']]) {
    await assert.rejects(promisify(execFile)(process.execPath, ['apps/server/src/cli.ts', 'db', ...args]),
      /Usage: trimtab db/);
  }
});
