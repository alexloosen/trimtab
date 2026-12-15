import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { ACTION_TYPES, defaultCatalog, type Connector } from '@trimtab/connectors';
import { SERVER, type Action, type Case } from '@trimtab/core';
import { Installation } from '@trimtab/db';
import { resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { createServices, StoredPolicy } from '../src/services/index.ts';
import { loadTenantConfig } from '../src/tenant-config.ts';
import { TEST_SETUP } from './helpers.ts';

let dir: string;
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'trimtab-tenants-'));
});
after(() => rm(dir, { recursive: true, force: true }));

const write = (tenant: string, yaml: string) => writeFile(join(dir, `${tenant}.yaml`), yaml, 'utf8');

test('a tenant without a file has no configuration, so it runs simulated', async () => {
  assert.equal(await loadTenantConfig('nobody', {}, dir), null);
});

test('a tenant takes the installation settings from the environment and nothing tenant-specific', async () => {
  await write('acme', 'TRIMTAB_IMAP_HOST: imap.acme.test\nTRIMTAB_IMAP_USER: support\nTRIMTAB_IMAP_PASSWORD: ${ACME_IMAP_PASSWORD}\n');
  const env = {
    DATABASE_URL: 'postgres://db/trimtab',
    PORT: '4300',
    TRIMTAB_REQUIRE_SETTINGS_KEY: 'on',
    ACME_IMAP_PASSWORD: 'from-the-environment',
    // The default tenant's: none of it may reach acme.
    TRIMTAB_GITHUB_TOKEN: 'github_pat_default',
    TRIMTAB_GITHUB_REPOS: 'default/repo',
    TRIMTAB_SMTP_HOST: 'smtp.default.test',
    TRIMTAB_RUNNER: 'claude-code',
  };
  const config = await loadTenantConfig('acme', env, dir);
  assert.ok(config);
  assert.equal(config.databaseUrl, 'postgres://db/trimtab');
  assert.equal(config.port, 4300);
  assert.equal(config.requireSettingsKey, true);
  assert.deepEqual([config.imap?.host, config.imap?.password], ['imap.acme.test', 'from-the-environment']);
  assert.deepEqual([config.github, config.smtp, config.runner, config.pipelineFile], [null, null, null, null]);
  assert.equal(config.runsDir, join('data', 'tenants', 'acme', 'runs'));
});

test('n8n discovery requires a separate key and URL for each tenant', async () => {
  const url = 'https://workflows.example.org';
  const env = { TRIMTAB_N8N_DISCOVERY_URL: url, TRIMTAB_N8N_DISCOVERY_API_KEY: 'default-fixture' };
  assert.equal(loadConfig({ TRIMTAB_N8N_DISCOVERY_URL: url, TRIMTAB_N8N_TOKEN: 'webhook-fixture' }).n8nDiscovery, null);
  assert.deepEqual(loadConfig(env).n8nDiscovery, { url, apiKey: 'default-fixture' });
  await write('reader', 'TRIMTAB_N8N_DISCOVERY_URL: ' + url);
  assert.equal((await loadTenantConfig('reader', env, dir))?.n8nDiscovery, null);
  await write('reader', 'TRIMTAB_N8N_DISCOVERY_URL: ' + url + '\nTRIMTAB_N8N_DISCOVERY_API_KEY: plain');
  await assert.rejects(loadTenantConfig('reader', env, dir), /is a secret/);
  await write('reader', 'TRIMTAB_N8N_DISCOVERY_URL: ' + url + '\nTRIMTAB_N8N_DISCOVERY_API_KEY: ${READER_KEY}');
  assert.deepEqual((await loadTenantConfig('reader', { ...env, READER_KEY: 'other-fixture' }, dir))?.n8nDiscovery,
    { url, apiKey: 'other-fixture' });
});

test('secrets in a tenant file are references to environment variables, never values', async () => {
  await write('leaky', 'TRIMTAB_GITHUB_TOKEN: github_pat_written_down\nTRIMTAB_GITHUB_REPOS: acme/app\n');
  await assert.rejects(loadTenantConfig('leaky', {}, dir), /TRIMTAB_GITHUB_TOKEN is a secret; write it as \$\{VARIABLE\}/);
  await write('missing', 'TRIMTAB_GITHUB_TOKEN: ${ACME_TOKEN}\nTRIMTAB_GITHUB_REPOS: acme/app\n');
  await assert.rejects(loadTenantConfig('missing', {}, dir), /refers to ACME_TOKEN, which is not set/);
});

test('a tenant file may not set installation settings or unknown ones', async () => {
  await write('port', 'PORT: 5000\n');
  await assert.rejects(loadTenantConfig('port', {}, dir), /PORT is the same for every tenant/);
  await write('key', 'TRIMTAB_REQUIRE_SETTINGS_KEY: off\n');
  await assert.rejects(loadTenantConfig('key', {}, dir), /TRIMTAB_REQUIRE_SETTINGS_KEY is the same for every tenant/);
  await write('typo', 'TRIMTAB_IMAP_HOTS: imap.acme.test\n');
  await assert.rejects(loadTenantConfig('typo', {}, dir), /TRIMTAB_IMAP_HOTS is not a tenant setting/);
});

test('each tenant carries out its actions with its own connectors', async () => {
  const installation = new Installation(testDatabaseUrl());
  await resetDatabase(installation.pool('default'));
  await installation.migrate();
  await installation.createTenant({ id: 'acme', name: 'Acme', by: TEST_SETUP });
  const carriedOut: string[] = [];
  const acmeTickets: Connector = {
    id: 'acme-tickets',
    describe: () => ({ name: 'Test', real: true, details: [] }),
    actionTypes: ACTION_TYPES.filter((spec) => spec.type === 'ticket.create'),
    execute: async (action) => {
      carriedOut.push(String(action.payload.title));
      return { summary: 'Filed in Acme’s tracker' };
    },
    // Undoable, so the policy keeps ticket.create at T1 and it runs on its own (ADR 0017).
    undo: [{ type: 'ticket.create', how: 'Removes the ticket', restores: true }],
    compensate: async () => ({ summary: 'Removed from Acme’s tracker' }),
  };
  const app = buildApp({
    pool: installation.pool('default'),
    policy: new StoredPolicy(installation.pool('default')),
    installation,
    tenantOptions: (tenantId) => (tenantId === 'acme' ? { catalog: defaultCatalog([acmeTickets]) } : undefined),
    runBackgroundJobs: true,
  });
  try {
    await app.ready();
    const source = await readFile(loadConfig({}).policyFile, 'utf8');
    const tokens: Record<string, string> = {};
    for (const id of ['default', 'acme']) {
      const services = createServices(installation.pool(id), new StoredPolicy(installation.pool(id)), { tenantId: id });
      await services.policyVersions.fromFile(source, 'default.yaml', SERVER);
      tokens[id] = (await services.agents.register('intake', 'Intake', TEST_SETUP)).token;
    }
    const as = (id: string) => ({ authorization: `Bearer ${tokens[id]}` });
    const executed: Record<string, Action> = {};
    for (const id of ['default', 'acme']) {
      const opened = await app.inject({ method: 'POST', url: '/api/cases', headers: as(id), payload: { title: `Request at ${id}`, source: 'mail' } });
      const caseId = opened.json<Case>().id;
      const proposed = await app.inject({
        method: 'POST',
        url: '/api/actions',
        headers: as(id),
        payload: { caseId, type: 'ticket.create', target: { board: 'b' }, payload: { title: `Ticket of ${id}` }, reason: 'Track it.' },
      });
      assert.equal(proposed.statusCode, 201, proposed.body);
      const deadline = Date.now() + 10_000;
      let action = proposed.json<Action>();
      while (action.status !== 'executed' && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 200));
        action = await createServices(installation.pool(id), new StoredPolicy(installation.pool(id)), { tenantId: id }).actions.get(action.id);
      }
      executed[id] = action;
    }
    assert.deepEqual(carriedOut, ['Ticket of acme'], 'only acme used its connector');
    assert.equal(executed.acme?.execution?.result?.summary, 'Filed in Acme’s tracker');
    assert.equal(executed.default?.execution?.result?.simulated, true, 'the default tenant simulated its ticket');
  } finally {
    await app.close();
    await installation.end();
  }
});
