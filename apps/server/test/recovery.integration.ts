import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { appendFile, copyFile, mkdir, mkdtemp, open, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import type { Action } from '@trimtab/core';
import {
  activePolicyVersion, findUserBySlackId, findUserByTeamsId, getUser, Installation, listActions, listCases, listMessages, listSettings, listWorkflows,
} from '@trimtab/db';
import { tablesWithText } from '@trimtab/db/testing';
import { anchorFileFor } from '../src/config.ts';
import { withRecoveryDatabase } from '../src/recovery-postgres.ts';
import { createServices, FileAnchorSink, StoredPolicy } from '../src/services/index.ts';
import { SecretBox } from '../src/settings/secret-box.ts';
import { storedConfiguration } from '../src/settings/stored.ts';

// The last pre-Phase 17 build has the same dependency lock and ends at migration 038.
const BASELINE = '7873b5061cce3dc00cebf83ba560755a94c4c583';
const execute = promisify(execFile);
const by = { type: 'system', id: 'cli' } as const;
const secret = (id: string) => 'synthetic recovery value for ' + id;

async function extractBaseline(directory: string) {
  const archive = join(directory, 'source.tar');
  await execute('git', ['archive', '--output=' + archive, BASELINE, 'package.json', 'packages', 'apps/server/src', 'policies/default.yaml']);
  await execute('tar', ['-xf', archive, '-C', directory]);
  // Resolve @trimtab/* imports inside the historical checkout, sharing only third-party packages.
  const scope = join(directory, 'node_modules', '@trimtab');
  await mkdir(scope, { recursive: true });
  for (const name of await readdir(join(directory, 'packages'))) {
    await symlink(join(directory, 'packages', name), join(scope, name), 'junction');
  }
  // npm nests the connector's Ajv 8 separately from ESLint's Ajv 6.
  const nested = 'packages/connectors/node_modules';
  await symlink(resolve(nested), join(directory, nested), 'junction');
}

function decisions(actions: Action[]) {
  return actions.map(({ id, caseId, status, policyVersion }) => ({ id, caseId, status, policyVersion }));
}

async function populate(directory: string, databaseUrl: string, anchorFile: string, key: string) {
  const load = (file: string) => import(pathToFileURL(join(directory, file)).href);
  const old: typeof import('@trimtab/db') = await load('packages/db/src/index.ts');
  const services: typeof import('../src/services/index.ts') = await load('apps/server/src/services/index.ts');
  const demo: typeof import('../src/demo.ts') = await load('apps/server/src/demo.ts');
  const keys: typeof import('../src/settings/secret-box.ts') = await load('apps/server/src/settings/secret-box.ts');
  const box = new keys.SecretBox(Buffer.from(key, 'base64'));
  const db = new old.Installation(databaseUrl);
  const expected = new Map<string, ReturnType<typeof decisions>>();
  try {
    const migrated = await db.migrate();
    assert.equal(migrated.public?.at(-1), '038_delivery_events.sql');
    await db.createTenant({ id: 'second', name: 'Other tenant', by });
    for (const { id } of await db.tenants()) {
      const pool = db.pool(id);
      const tenant = services.createServices(pool, new services.StoredPolicy(pool), {
        tenantId: id, anchors: new services.FileAnchorSink(anchorFileFor(anchorFile, id)),
      });
      await tenant.policyVersions.fromFile(await readFile(join(directory, 'policies/default.yaml'), 'utf8'), 'default.yaml', by);
      await tenant.audit.anchorNow();
      await demo.seedDemo(tenant);
      // Exercise the old contact API so a populated migration can never silently verify a typed claim.
      await tenant.users.create('legacy', 'Legacy approver', 'approver', by);
      await tenant.users.setContact('legacy', {
        email: 'legacy@example.test', notifyByEmail: true, slackUserId: 'U_LEGACY', teamsUserId: 'teams-legacy',
      }, by);
      assert.equal((await old.findUserBySlackId(pool, 'U_LEGACY'))?.id, 'legacy');
      assert.equal((await old.findUserByTeamsId(pool, 'teams-legacy'))?.id, 'legacy');
      const name = 'var:EXAMPLE';
      await old.saveSettings(pool, [{ key: name, content: {
        kind: 'encrypted', bytes: box.encrypt(secret(id), keys.bindingOf(id, name)),
      } }], by);
      await tenant.audit.anchorNow();
      expected.set(id, decisions(await old.listActions(pool)));
    }
    return expected;
  } finally {
    await db.end();
  }
}

async function checkRotatedBackup(options: {
  directory: string; databaseUrl: string; container: string; anchorFile: string; key: string; env: NodeJS.ProcessEnv;
}) {
  const { directory, databaseUrl, container, anchorFile, key, env } = options;
  const next = SecretBox.newKey();
  const rotation = await execute(process.execPath, ['apps/server/src/rotate-settings-key.ts'], {
    windowsHide: true, env: { ...env, DATABASE_URL: databaseUrl, TRIMTAB_SECRET_KEY: key, TRIMTAB_NEW_SECRET_KEY: next },
  });
  assert.match(rotation.stdout, /Re-encrypted 2 settings/);
  assert.ok(!rotation.stdout.includes(key) && !rotation.stdout.includes(next));
  const token = 'tt_' + 'B'.repeat(43);
  const card = '4532-0151-1283-0366';
  const repository = 'team/alpha';
  const source = new Installation(databaseUrl);
  const cases = new Map<string, string>();
  try {
    for (const { id } of await source.tenants()) {
      const pool = source.pool(id);
      const tenant = createServices(pool, new StoredPolicy(pool), {
        tenantId: id, anchors: new FileAnchorSink(anchorFileFor(anchorFile, id)),
        projectRules: { administrators: ['owner'], repositories: { [repository]: { users: {}, agents: [] } } },
      });
      const item = await tenant.cases.open({ repository, title: 'Recovery check', openedBy: by,
        description: 'Public context ' + token + ' ' + card });
      cases.set(id, item.case.id);
      await tenant.audit.anchorNow();
    }
  } finally {
    await source.end();
  }
  const path = join(directory, 'rotated');
  await execute(process.execPath, ['apps/server/src/cli.ts', 'db', 'backup', path, container], {
    windowsHide: true, env: { ...env, DATABASE_URL: databaseUrl, TRIMTAB_SECRET_KEY: next, TRIMTAB_ANCHOR_FILE: anchorFile },
  });
  const archive = await open(join(path, 'database.dump'), 'r');
  try {
    await withRecoveryDatabase(async restored => {
      const copy = new Installation(restored.databaseUrl);
      try {
        assert.equal(cases.size, 2);
        for (const [id, caseId] of cases) {
          const pool = copy.pool(id);
          const settings = await listSettings(pool);
          const read = (k: string) => storedConfiguration(settings, new SecretBox(Buffer.from(k, 'base64')), id);
          assert.throws(() => read(key));
          assert.equal(read(next).variables.EXAMPLE, secret(id));
          assert.match(JSON.stringify(await listMessages(pool, caseId)), /Public context/);
          assert.deepEqual(await tablesWithText(pool, [token, card, secret(id)]), []);
          const tenant = createServices(pool, new StoredPolicy(pool), {
            tenantId: id, anchors: new FileAnchorSink(anchorFileFor(anchorFile, id)),
          });
          assert.equal((await tenant.audit.verify()).ok, true);
        }
      } finally {
        await copy.end();
      }
    }, archive);
  } finally {
    await archive.close();
  }
}

test('a populated older installation survives backup, isolated restore, upgrade and key rotation across tenants', { timeout: 180_000 }, async t => {
  await mkdir('dist', { recursive: true });
  const directory = await mkdtemp(resolve('dist', 'recovery-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await extractBaseline(directory);
  const backup = join(directory, 'backup');
  const anchorFile = join(directory, 'independent', 'anchors.jsonl');
  const keyFile = join(directory, 'key', 'secret.key');
  const recoveredKey = join(directory, 'recovered.key');
  const recoveredAnchors = join(directory, 'recovered.jsonl');
  await mkdir(join(directory, 'key'));
  const key = SecretBox.newKey();
  await writeFile(keyFile, key, { mode: 0o600 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(SystemRoot|Path|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|ProgramFiles|DOCKER_CONTEXT|DOCKER_CONFIG|DOCKER_HOST|XDG_RUNTIME_DIR)$/i.test(name)));
  await withRecoveryDatabase(async ({ container, databaseUrl }) => {
    const expected = await populate(directory, databaseUrl, anchorFile, key);
    const cli = async (command: string, overrides: NodeJS.ProcessEnv = {}) => {
      const args = ['apps/server/src/cli.ts', 'db', command, backup];
      if (command === 'backup') args.push(container);
      const { stdout } = await execute(process.execPath, args, {
        windowsHide: true, env: { ...env, TRIMTAB_SECRET_KEY_FILE: command === 'backup' ? keyFile : recoveredKey,
          TRIMTAB_ANCHOR_FILE: command === 'backup' ? anchorFile : recoveredAnchors,
          DATABASE_URL: command === 'rehearse' ? 'postgres://127.0.0.1:1/unreachable' : databaseUrl, ...overrides },
      });
      assert.ok(!stdout.includes(key) && !stdout.includes('synthetic recovery value') && !stdout.includes(databaseUrl));
      return stdout;
    };
    const saved = await cli('backup');
    assert.deepEqual((await readdir(backup)).sort(), ['database.dump', 'manifest.enc']);
    await assert.rejects(cli('backup'), /EEXIST/);
    await assert.rejects(cli('rehearse'), /Restore the settings key/);
    await copyFile(keyFile, recoveredKey);
    for (const id of expected.keys()) await copyFile(anchorFileFor(anchorFile, id), anchorFileFor(recoveredAnchors, id));
    await assert.rejects(cli('verify-recovery'), /Pending migrations/);
    await assert.rejects(cli('rehearse', { TRIMTAB_SECRET_KEY: SecretBox.newKey() }), /authenticate the backup manifest/);
    const rehearsal = await cli('rehearse');
    t.diagnostic(rehearsal.trim());
    const { migrations, elapsedMs, ...restored } = JSON.parse(rehearsal);
    assert.deepEqual(restored, JSON.parse(saved));
    assert.ok(elapsedMs > 0);
    for (const schema of ['public', 'tenant_second']) {
      assert.equal(migrations[schema][0], '039_external_runs.sql');
      assert.ok(migrations[schema].includes('043_workflows.sql'));
      assert.ok(migrations[schema].includes('044_project_access.sql'));
      assert.ok(migrations[schema].includes('045_effect_recovery.sql'));
      assert.ok(migrations[schema].includes('046_isolated_runs.sql'));
      assert.ok(migrations[schema].includes('047_chat_ownership.sql'));
      assert.ok(migrations[schema].includes('048_external_step_controls.sql'));
      assert.ok(migrations[schema].includes('049_worker_commands.sql'));
      assert.ok(migrations[schema].includes('050_workflow_steps.sql'));
    }
    assert.equal(restored.tenants.length, 2);
    for (const tenant of restored.tenants) {
      assert.equal(tenant.anchorsChecked, 2);
      assert.equal(tenant.encryptedSettings, 1);
      assert.equal(tenant.cases, 3);
      assert.equal(tenant.actions, 10);
      assert.equal(tenant.queued, 4);
      assert.equal(tenant.policyVersions, 1);
    }

    // The source is still on the old version. Exercise the same upgrade in place, without workers.
    const db = new Installation(databaseUrl);
    try {
      assert.deepEqual(await db.migrate(), migrations);
      assert.deepEqual(await db.migrate(), {});
      for (const [id, before] of expected) {
        const pool = db.pool(id);
        assert.deepEqual(decisions(await listActions(pool)), before);
        const account = await getUser(pool, 'legacy');
        assert.equal(account.email, 'legacy@example.test');
        assert.equal(account.notifyByEmail, true);
        assert.equal(account.slackUserId, null);
        assert.equal(account.teamsUserId, null);
        assert.equal(await findUserBySlackId(pool, 'U_LEGACY'), null);
        assert.equal(await findUserByTeamsId(pool, 'teams-legacy'), null);
        const policy = await activePolicyVersion(pool);
        assert.ok(policy && before.every(action => action.policyVersion === policy.version));
        assert.equal((await listCases(pool)).length, 3);
        assert.deepEqual(await listWorkflows(pool), []);
        const box = new SecretBox(Buffer.from(key, 'base64'));
        assert.equal(storedConfiguration(await listSettings(pool), box, id).variables.EXAMPLE, secret(id));
      }
    } finally {
      await db.end();
    }
    assert.equal(await cli('verify-recovery'), saved);
    const anchors = anchorFileFor(recoveredAnchors, 'second');
    const lines = (await readFile(anchors, 'utf8')).trim().split('\n');
    await writeFile(anchors, lines.slice(1).join('\n'));
    await assert.rejects(cli('verify-recovery'), /independent anchors differ/);
    await assert.rejects(cli('rehearse'), /independent anchors differ/);
    assert.equal((await readFile(anchorFileFor(anchorFile, 'second'), 'utf8')).trim(), lines.join('\n'));
    await appendFile(join(backup, 'database.dump'), 'corruption');
    await assert.rejects(cli('rehearse'), /dump checksum/);
    await appendFile(join(backup, 'manifest.enc'), 'corruption');
    await assert.rejects(cli('rehearse'), /authenticate the backup manifest/);
    await checkRotatedBackup({ directory, databaseUrl, container, anchorFile, key, env });
  });
});
