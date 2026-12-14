import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parsePipeline } from '@trimtab/pipeline';
import { DEFAULT_TENANT_ID } from '@trimtab/core';
import { listSettings } from '@trimtab/db';
import type { SettingsOverview } from '../src/services/index.ts';
import { SecretBox } from '../src/settings/secret-box.ts';
import { NOTHING_STORED, storedConfiguration } from '../src/settings/stored.ts';
import { assembleTenant, settingsOptionsFor } from '../src/tenant-assembly.ts';
import { apiClient, useTestApp } from './helpers.ts';

// The server's environment for these tests: no mail, no GitHub, the pipeline off.
const ENV: NodeJS.ProcessEnv = { TRIMTAB_PIPELINE: 'off' };
const box = new SecretBox(Buffer.alloc(32, 7));
const atStart = await assembleTenant(DEFAULT_TENANT_ID, ENV, NOTHING_STORED);
atStart?.setup.close();
const settings = await settingsOptionsFor(DEFAULT_TENANT_ID, ENV, box, atStart);
const context = useTestApp({ settings });
const api = apiClient(context);

const put = (changes: { key: string; value: string | null }[], who: 'admin' | 'approver' = 'admin') =>
  api.inject({ method: 'PUT', url: '/api/settings', payload: { changes } }, who);
const overview = async () => (await api.inject({ method: 'GET', url: '/api/settings' }, 'admin')).json<SettingsOverview>();
const stored = async () => storedConfiguration(await listSettings(context.pool), box, DEFAULT_TENANT_ID);

const N8N = `baseUrl: http://localhost:5678
secret: \${ACME_N8N_SECRET}
types:
  - type: ticket.move
    description: Move a ticket.
    target: { type: object, properties: { ticket: { type: string } }, required: [ticket], additionalProperties: false }
    payload: { type: object, properties: { list: { type: string } }, required: [list], additionalProperties: false }
    webhook: /webhook/ticket-move
`;

test('admins set settings in the console; they go over the environment, wait for a restart and are audited', async () => {
  assert.equal((await put([{ key: 'TRIMTAB_SMTP_HOST', value: 'smtp.example.com' }], 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'GET', url: '/api/settings' }, 'approver')).statusCode, 403);

  const saved = await put([
    { key: 'TRIMTAB_SMTP_HOST', value: 'smtp.example.com' },
    { key: 'TRIMTAB_MAIL_FROM', value: 'Support <support@example.com>' },
  ]);
  assert.equal(saved.statusCode, 200, saved.body);
  const now = saved.json<SettingsOverview>();
  assert.equal(now.pending, true, 'it applies when the server starts next');
  const host = now.settings.find((setting) => setting.key === 'TRIMTAB_SMTP_HOST');
  assert.equal(host?.console && 'value' in host.console ? host.console.value : null, 'smtp.example.com');

  const assembled = await assembleTenant(DEFAULT_TENANT_ID, { ...ENV, TRIMTAB_SMTP_HOST: 'from-the-environment' }, await stored());
  assert.equal(assembled?.config.smtp?.host, 'smtp.example.com', 'the console wins over the environment');
  assembled?.setup.close();

  const entry = (await api.auditEntries()).find((e) => e.eventType === 'setting.changed' && e.subject.id === 'TRIMTAB_SMTP_HOST');
  assert.deepEqual([entry?.actor, entry?.payload], [{ type: 'human', id: 'admin' }, { value: 'smtp.example.com' }]);

  assert.equal((await put([{ key: 'TRIMTAB_SMTP_HOST', value: null }])).statusCode, 200);
  const afterRemove = await overview();
  assert.equal(afterRemove.settings.find((setting) => setting.key === 'TRIMTAB_SMTP_HOST')?.console, null, 'removed: the environment decides again');
  assert.equal(afterRemove.pending, true, 'removing a setting still marks changes pending until reload/restart');
});

test('secrets are stored encrypted, never shown again, and audited without their value', async () => {
  assert.equal((await put([{ key: 'TRIMTAB_SMTP_PASSWORD', value: 'hunter2-but-longer' }])).statusCode, 200);
  const [row] = await listSettings(context.pool);
  assert.equal(row?.content.kind, 'encrypted');
  assert.ok(row?.content.kind === 'encrypted' && !row.content.bytes.toString('utf8').includes('hunter2'));

  const shown = await api.inject({ method: 'GET', url: '/api/settings' }, 'admin');
  assert.ok(!shown.body.includes('hunter2'));
  const audited = (await api.auditEntries()).find((e) => e.subject.id === 'TRIMTAB_SMTP_PASSWORD');
  assert.deepEqual(audited?.payload, { secret: true });
  assert.equal((await stored()).settings.TRIMTAB_SMTP_PASSWORD, 'hunter2-but-longer');

  // Bound to its key: the same bytes under another setting don't decrypt.
  assert.ok(row?.content.kind === 'encrypted');
  assert.throws(() => storedConfiguration([{ ...row, key: 'TRIMTAB_IMAP_PASSWORD' }], box, DEFAULT_TENANT_ID));
});

test('a change the server could not start with is not saved, and says why', async () => {
  const refused = await put([
    { key: 'TRIMTAB_SMTP_HOST', value: 'smtp.example.com' },
    { key: 'TRIMTAB_MAIL_FROM', value: 'not an address' },
  ]);
  assert.equal(refused.statusCode, 400);
  assert.match(refused.json<{ error: string }>().error, /^Not saved, the server could not start with it: TRIMTAB_MAIL_FROM must be an address/);

  assert.equal((await put([{ key: 'TRIMTAB_RUN_CONCURRENCY', value: 'many' }])).statusCode, 400, 'checked against its kind');
  assert.equal((await put([{ key: 'TRIMTAB_PIPELINE', value: 'maybe' }])).statusCode, 400);
  assert.equal((await put([{ key: 'DATABASE_URL', value: 'postgres://elsewhere' }])).statusCode, 400, 'installation settings stay in the environment');
  assert.deepEqual(await listSettings(context.pool), []);
});

test('the n8n action types are set in the console with the variables their secrets refer to', async () => {
  const missing = await put([{ key: 'doc:n8n', value: N8N }]);
  assert.equal(missing.statusCode, 400);
  assert.match(missing.json<{ error: string }>().error, /ACME_N8N_SECRET, which is not set/);

  const saved = await put([
    { key: 'var:ACME_N8N_SECRET', value: 'shared-with-n8n' },
    { key: 'doc:n8n', value: N8N },
  ]);
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json<SettingsOverview>().variables.map((variable) => variable.name), ['ACME_N8N_SECRET']);

  const assembled = await assembleTenant(DEFAULT_TENANT_ID, ENV, await stored());
  assert.equal(assembled?.setup.catalog.connectorFor('ticket.move').id, 'n8n');
  assembled?.setup.close();
});

test('roles are added or replaced in the console, and must be valid', async () => {
  assert.equal((await put([{ key: 'doc:role:triage', value: 'no front matter' }])).statusCode, 400);
  const role = '---\ndescription: Sorts new tickets.\nruntime: gemini\nmodel: flash\n---\nSort the ticket into the right list.';
  assert.equal((await put([{ key: 'doc:role:triage', value: role }])).statusCode, 200);

  const assembled = await assembleTenant(DEFAULT_TENANT_ID, ENV, await stored());
  const triage = assembled?.setup.runner.roles.get('triage');
  assert.deepEqual([triage?.runtime, triage?.model], ['gemini', 'flash']);
  assert.ok(assembled?.setup.runner.roles.has('clarifier'), 'the files keep their roles');
  assembled?.setup.close();

  const listed = (await overview()).roles.find((entry) => entry.id === 'clarifier');
  assert.equal(listed?.base?.file, 'clarifier.md', 'file roles are listed to start editing from');
});

test('without TRIMTAB_SECRET_KEY, secrets stay in the environment', async () => {
  const noKey = await settingsOptionsFor(DEFAULT_TENANT_ID, ENV, null, null);
  const { SettingsService } = await import('../src/services/index.ts');
  const service = new SettingsService(context.pool, { ...noKey, tenantId: DEFAULT_TENANT_ID });
  await assert.rejects(service.update([{ key: 'var:TOKEN', value: 'x' }], { type: 'human', id: 'admin' }), /TRIMTAB_SECRET_KEY/);
  assert.equal((await service.overview()).secretsEnabled, false);
});

test('a service configured to require its settings key never generates one during restart', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-service-key-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'secret.key');
  await assert.rejects(SecretBox.load(undefined, file, 'require'), /restore/i);
  assert.equal(existsSync(file), false);
  assert.equal((await SecretBox.load(SecretBox.newKey(), file, 'require')).created, false);
  assert.equal(existsSync(file), false);
});

test('without TRIMTAB_SECRET_KEY, the installation creates its key file once and keeps using it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-key-'));
  try {
    const file = join(dir, 'data', 'secret.key');
    const first = await SecretBox.load(undefined, file);
    assert.equal(first.created, true);
    const sealed = first.box.encrypt('sk-test', 'default:TRIMTAB_OPENAI_API_KEY');
    const again = await SecretBox.load(undefined, file);
    assert.equal(again.created, false);
    assert.equal(again.box.decrypt(sealed, 'default:TRIMTAB_OPENAI_API_KEY'), 'sk-test', 'the same key after a restart');
    const fromEnvironment = await SecretBox.load(Buffer.alloc(32, 9).toString('base64'), file);
    assert.throws(() => fromEnvironment.box.decrypt(sealed, 'default:TRIMTAB_OPENAI_API_KEY'), 'TRIMTAB_SECRET_KEY goes first');
    assert.equal(readFileSync(file, 'utf8').trim().length, 44);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('admins restart the server to apply changes, audited with how many were waiting; without a supervisor, they are told how', async () => {
  assert.equal((await api.inject({ method: 'POST', url: '/api/server/restart' }, 'approver')).statusCode, 403, 'only admins');
  const unsupervised = await api.inject({ method: 'POST', url: '/api/server/restart' }, 'admin');
  assert.equal(unsupervised.statusCode, 409);
  assert.match(unsupervised.json<{ error: string }>().error, /restarted the way it was started/);
  assert.equal((await overview()).restartable, false);

  const { SettingsService } = await import('../src/services/index.ts');
  let restarts = 0;
  const service = new SettingsService(context.pool, { ...settings, tenantId: DEFAULT_TENANT_ID, restart: () => (restarts += 1) });
  await service.update([{ key: 'TRIMTAB_SMTP_PORT', value: '587' }], { type: 'human', id: 'admin' });
  const before = await service.overview();
  assert.deepEqual([before.restartable, before.pending], [true, true]);
  await service.restart({ type: 'human', id: 'admin' });
  assert.equal(restarts, 1);
  const entry = (await api.auditEntries()).at(-1);
  assert.deepEqual(
    [entry?.eventType, entry?.actor, entry?.subject, entry?.payload],
    ['server.restart_requested', { type: 'human', id: 'admin' }, { type: 'server', id: 'trimtab' }, { pendingChanges: 1 }],
  );
});

test('editing the shipped plan rule preserves deterministic proposals and untouched YAML rules', async () => {
  const source = readFileSync(new URL('../../../pipelines/customer-request.yaml', import.meta.url), 'utf8');
  const { id, description, rules, maxRunsPerCase, maxUsdPerDay } = parsePipeline(source);
  const review = rules.find(rule => rule.name === 'review-proposed-plan');
  const merge = rules.find(rule => rule.propose);
  assert.ok(review && merge?.propose);
  review.stage = 'Reviewing the revised plan';
  merge.propose.method = 'rebase';
  const save = await api.inject({ method: 'PUT', url: '/api/config/pipeline', payload: {
    id, description, maxRunsPerCase, maxUsdPerDay, rules,
  } });
  assert.equal(save.statusCode, 200, save.body.slice(0, 400));
  const yaml = (await stored()).documents.pipeline;
  assert.ok(yaml);
  assert.deepEqual(parsePipeline(yaml).rules, rules);
});
