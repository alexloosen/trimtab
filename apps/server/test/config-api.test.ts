import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { DEFAULT_TENANT_ID, type TenantConfigOverview } from '@trimtab/core';
import { createUser, Installation, recordLoginSuccess } from '@trimtab/db';
import { resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp, type TenantOptions } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { CSRF_HEADER, SESSION_COOKIE, sessionCookieOf, TENANT_HEADER } from '../src/routes/auth.ts';
import { ClaudeCodeLauncher } from '../src/runner/claude-code-launcher.ts';
import { GeminiLauncher } from '../src/runner/gemini-launcher.ts';
import { StoredPolicy } from '../src/services/index.ts';
import { hashPassword, hashToken, newToken } from '../src/services/secrets.ts';
import { SecretBox } from '../src/settings/secret-box.ts';
import { assembleTenant, readStoredConfiguration, settingsOptionsFor } from '../src/tenant-assembly.ts';
import { TEST_PASSWORD, TEST_SETUP } from './helpers.ts';

process.env.TRIMTAB_PASSWORD_HASH_COST = '14';

const BASE_ENV: NodeJS.ProcessEnv = {
  TRIMTAB_PIPELINE: 'off',
  TRIMTAB_SMTP_HOST: 'env-smtp.example.com',
  TRIMTAB_MAIL_FROM: 'Env <env@example.com>',
};

const box = new SecretBox(Buffer.alloc(32, 11));
let installation: Installation;
let app: FastifyInstance;
let adminSession: string;
let passwordHash: string;

async function loadOptions(tenantId: string): Promise<TenantOptions> {
  const stored = await readStoredConfiguration(installation.pool(tenantId), tenantId, box);
  const assembled = await assembleTenant(tenantId, BASE_ENV, stored);
  const settings = await settingsOptionsFor(tenantId, BASE_ENV, box, assembled);
  if (!assembled) return { config: null, settings };
  return { ...assembled.setup, config: assembled.config, settings };
}

async function seedTenantAdmin(tenantId: string): Promise<string> {
  const pool = installation.pool(tenantId);
  await createUser(pool, { id: 'admin', displayName: 'Admin', role: 'admin', passwordHash, by: TEST_SETUP });
  const token = newToken('tts_', tenantId);
  await recordLoginSuccess(pool, { userId: 'admin', sessionTokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) });
  return token;
}

function asAdmin(options: InjectOptions, tenantId = DEFAULT_TENANT_ID, session = adminSession) {
  const cookieName = tenantId === DEFAULT_TENANT_ID ? SESSION_COOKIE : sessionCookieOf(tenantId);
  return app.inject({
    ...options,
    headers: { cookie: `${cookieName}=${session}`, [CSRF_HEADER]: '1', [TENANT_HEADER]: tenantId, ...options.headers },
  });
}

before(async () => {
  installation = new Installation(testDatabaseUrl());
  passwordHash = await hashPassword(TEST_PASSWORD);
});

beforeEach(async () => {
  await app?.close();
  await resetDatabase(installation.pool(DEFAULT_TENANT_ID));
  await installation.migrate();
  const initialDefault = await loadOptions(DEFAULT_TENANT_ID);
  const defaultPolicySource = await (await import('node:fs/promises')).readFile(loadConfig({}).policyFile, 'utf8');
  const { PolicyService } = await import('../src/services/index.ts');
  await new PolicyService(installation.pool(DEFAULT_TENANT_ID)).fromFile(defaultPolicySource, 'default.yaml', TEST_SETUP);
  adminSession = await seedTenantAdmin(DEFAULT_TENANT_ID);
  app = buildApp({
    ...initialDefault,
    pool: installation.pool(DEFAULT_TENANT_ID),
    policy: new StoredPolicy(installation.pool(DEFAULT_TENANT_ID)),
    installation,
    loadTenantOptions: loadOptions,
    mcp: { executionWaitMs: 0 },
  });
  await app.ready();
});

after(async () => {
  await app?.close();
  await installation.end();
});

test('structured config updates live-reload the tenant immediately without requiring a server restart', async () => {
  const initial = (await asAdmin({ method: 'GET', url: '/api/config' })).json<TenantConfigOverview>();
  assert.equal(initial.system.liveReload, true);
  assert.equal(initial.system.pendingRestart, false);
  assert.equal(initial.mail.smtp.enabled, true);
  assert.equal(initial.mail.smtp.host, 'env-smtp.example.com');

  // Explicitly disable env-backed SMTP from the console; takes effect immediately via live reload.
  const disabledRes = await asAdmin({ method: 'PUT', url: '/api/config/mail', payload: { smtp: { enabled: false } } });
  assert.equal(disabledRes.statusCode, 200, disabledRes.body);
  const disabled = disabledRes.json<TenantConfigOverview>();
  assert.equal(disabled.mail.smtp.enabled, false);
  assert.equal(disabled.system.pendingRestart, false);
  assert.equal(
    disabled.connectors.some((connector) => connector.id === 'mail'),
    false,
    'mail connector is deactivated live',
  );

  // Configure n8n with a direct encrypted secret (no ${VAR} indirection) and one custom action type.
  const n8nRes = await asAdmin({
    method: 'PUT',
    url: '/api/config/n8n',
    payload: {
      enabled: true,
      baseUrl: 'http://127.0.0.1:5678',
      secret: 'direct-n8n-webhook-secret',
      types: [
        {
          type: 'ticket.move',
          description: 'Move a ticket to another list.',
          target: { type: 'object', properties: { ticket: { type: 'string' } }, required: ['ticket'], additionalProperties: false },
          payload: { type: 'object', properties: { list: { type: 'string' } }, required: ['list'], additionalProperties: false },
          webhook: '/webhook/move',
        },
      ],
    },
  });
  assert.equal(n8nRes.statusCode, 200, n8nRes.body);
  const afterN8n = n8nRes.json<TenantConfigOverview>();
  assert.equal(afterN8n.n8n.enabled, true);
  assert.equal(afterN8n.n8n.hasSecret, true);
  assert.equal(afterN8n.n8n.secretSource, 'console');
  assert.equal(afterN8n.n8n.usesSecretReference, false);
  assert.ok(afterN8n.connectors.some((connector) => connector.id === 'n8n' && connector.types.some((t) => t.type === 'ticket.move')));

  // Upsert a structured role and verify it appears live in /api/runner immediately.
  const roleRes = await asAdmin({
    method: 'PUT',
    url: '/api/config/roles/triage',
    payload: {
      description: 'Triages incoming feature requests.',
      tools: ['Read'],
      workspace: false,
      runtime: 'gemini',
      model: 'flash',
      instructions: 'Read the request and summarize the scope.',
    },
  });
  assert.equal(roleRes.statusCode, 200, roleRes.body);
  const runner = (await asAdmin({ method: 'GET', url: '/api/runner' })).json<{ roles: { id: string }[]; repos: string[] }>();
  assert.ok(runner.roles.some((role) => role.id === 'triage'), 'new role is live immediately');
  assert.deepEqual(runner.repos, []);

  // Remove the custom console role.
  const delRes = await asAdmin({ method: 'DELETE', url: '/api/config/roles/triage' });
  assert.equal(delRes.statusCode, 200, delRes.body);
  assert.equal(
    delRes.json<TenantConfigOverview>().roles.some((role) => role.id === 'triage'),
    false,
  );
});

test('dry-run connection checks test n8n and mail inputs before saving anything', async () => {
  const server = createServer((req, res) => {
    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok' }));
    } else {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    const okRes = await asAdmin({ method: 'POST', url: '/api/config/n8n/test', payload: { baseUrl } });
    assert.equal(okRes.statusCode, 200, okRes.body);
    assert.equal(okRes.json<{ ok: boolean }>().ok, true);

    const failRes = await asAdmin({ method: 'POST', url: '/api/config/mail/test', payload: { target: 'imap', host: '127.0.0.1', port: 1, user: 'u', password: 'p' } });
    assert.equal(failRes.statusCode, 200, failRes.body);
    assert.equal(failRes.json<{ ok: boolean }>().ok, false);

    // Nothing was persisted by the dry-run tests.
    const current = (await asAdmin({ method: 'GET', url: '/api/config' })).json<TenantConfigOverview>();
    assert.equal(current.n8n.configured, false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('tenant admins cannot set host binaries or workspace paths, cannot restart the whole server, and newly added tenants get full settings support', async () => {
  for (const unsafe of ['TRIMTAB_CLAUDE_COMMAND', 'TRIMTAB_CODEX_COMMAND', 'TRIMTAB_GEMINI_COMMAND', 'TRIMTAB_WORKSPACE_DIR']) {
    const res = await asAdmin({ method: 'PUT', url: '/api/settings', payload: { changes: [{ key: unsafe, value: '/tmp/evil' }] } });
    assert.equal(res.statusCode, 400, `${unsafe} must not be editable from the console`);
  }

  // Create a new tenant while the server is already running.
  await installation.createTenant({ id: 'acme', name: 'Acme', by: TEST_SETUP });
  const acmePolicySource = await (await import('node:fs/promises')).readFile(loadConfig({}).policyFile, 'utf8');
  const { PolicyService } = await import('../src/services/index.ts');
  await new PolicyService(installation.pool('acme')).fromFile(acmePolicySource, 'default.yaml', TEST_SETUP);
  const acmeSession = await seedTenantAdmin('acme');

  // Newly created tenant gets SecretBox, validation, and live reload immediately (not DEFAULT_SETTINGS_OPTIONS).
  const acmeConfig = (await asAdmin({ method: 'GET', url: '/api/config' }, 'acme', acmeSession)).json<TenantConfigOverview>();
  assert.equal(acmeConfig.system.secretsEnabled, true);
  assert.equal(acmeConfig.system.liveReload, true);
  assert.equal(acmeConfig.system.isDefaultTenant, false);

  // Validation still refuses broken settings on live-created tenants.
  const invalid = await asAdmin(
    { method: 'PUT', url: '/api/config/mail', payload: { smtp: { host: 'smtp.acme.test', from: 'not-an-email' } } },
    'acme',
    acmeSession,
  );
  assert.equal(invalid.statusCode, 400);

  // Non-default tenant admins cannot restart the shared server installation.
  const restartRes = await asAdmin({ method: 'POST', url: '/api/server/restart' }, 'acme', acmeSession);
  assert.equal(restartRes.statusCode, 403);
});

test('non-default tenant launchers never inherit host LLM credentials when allowHostAuth is false', () => {
  const claude = new ClaudeCodeLauncher(
    { command: 'claude', commandArgs: [], maxBudgetUsd: null, apiKey: null, allowHostAuth: false },
    { CLAUDE_CODE_USE_BEDROCK: '1' },
  );
  assert.equal(claude.access, null);
  const gemini = new GeminiLauncher(
    { command: 'gemini', commandArgs: [], maxBudgetUsd: null, apiKey: null, allowHostAuth: false },
    { GOOGLE_GENAI_USE_VERTEXAI: 'true' },
  );
  assert.equal(gemini.access, null);
});

test('GitHub issue sync and label filters save and live-reload through /api/config/github', async () => {
  const updatedRes = await asAdmin({
    method: 'PUT',
    url: '/api/config/github',
    payload: {
      enabled: true,
      token: 'ghp_test_token',
      repos: ['acme/web-app'],
      syncIssues: true,
      issueLabels: ['trimtab', 'bug'],
    },
  });
  assert.equal(updatedRes.statusCode, 200, updatedRes.body);
  const updated = updatedRes.json<TenantConfigOverview>();
  assert.equal(updated.github.enabled, true);
  assert.equal(updated.github.syncIssues, true);
  assert.deepEqual(updated.github.issueLabels, ['trimtab', 'bug']);
  assert.equal(updated.system.pendingRestart, false);

  const disabledIssuesRes = await asAdmin({
    method: 'PUT',
    url: '/api/config/github',
    payload: { syncIssues: false, issueLabels: [] },
  });
  assert.equal(disabledIssuesRes.statusCode, 200, disabledIssuesRes.body);
  const disabledIssues = disabledIssuesRes.json<TenantConfigOverview>();
  assert.equal(disabledIssues.github.syncIssues, false);
  assert.deepEqual(disabledIssues.github.issueLabels, []);
});
