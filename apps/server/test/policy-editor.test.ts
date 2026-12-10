import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { defaultCatalog, N8nConnector } from '@trimtab/connectors';
import {
  SERVER,
  type PolicyCatalogView,
  type PolicyRollbackResult,
  type PolicyValidationResult,
  type PolicyVersionWithSource,
} from '@trimtab/core';
import { createUser, setUserStatus } from '@trimtab/db';
import { applyPolicyDraft, parsePolicyDraft, parsePolicy } from '@trimtab/policy';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import type { RoleDefinition } from '../src/runner/roles.ts';
import { hashPassword } from '../src/services/secrets.ts';
import { createServices, StoredPolicy, type Services } from '../src/services/index.ts';
import { apiClient, sessionHeaders, TEST_PASSWORD, TEST_SETUP, useTestApp, type Who } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

let shipped: string;
let services: Services;
let app: FastifyInstance;
let passwordHash: string;

const TEST_ROLES = new Map<string, RoleDefinition>([
  [
    'planner',
    {
      id: 'planner',
      description: 'Plans tasks',
      instructions: 'Inspect and propose plans.',
      tools: ['Read'],
      allow: [],
      workspace: false,
      runtime: 'claude-code',
      model: null,
    },
  ],
  [
    'implementer',
    {
      id: 'implementer',
      description: 'Implements changes',
      instructions: 'Write code.',
      tools: ['Read', 'Edit'],
      allow: [],
      workspace: true,
      runtime: 'claude-code',
      model: null,
    },
  ],
]);

const n8n = new N8nConnector({
  baseUrl: 'http://127.0.0.1:5678',
  secret: 'test-secret',
  types: [
    {
      type: 'crm.sync',
      description: 'Sync customer record in CRM.',
      webhook: '/webhook/crm-sync',
      target: { type: 'object', properties: { accountId: { type: 'string' } }, required: ['accountId'], additionalProperties: false },
      payload: { type: 'object', properties: {}, additionalProperties: false },
    },
  ],
});

before(async () => {
  shipped = await readFile(loadConfig({}).policyFile, 'utf8');
  passwordHash = await hashPassword(TEST_PASSWORD);
  const catalog = defaultCatalog().with(n8n);
  services = createServices(context.pool, new StoredPolicy(context.pool), {
    catalog,
    runner: {
      launchers: [],
      roles: TEST_ROLES,
      workspace: null,
      repos: [],
      runsDir: '/tmp',
      mcpUrl: 'http://127.0.0.1:4100/mcp',
      timeoutMinutes: 10,
      concurrency: 1,
      onError: () => undefined,
    },
  });
  app = buildApp({
    pool: context.pool,
    policy: new StoredPolicy(context.pool),
    catalog,
    runner: {
      launchers: [],
      roles: TEST_ROLES,
      workspace: null,
      repos: [],
      runsDir: '/tmp',
      mcpUrl: 'http://127.0.0.1:4100/mcp',
      timeoutMinutes: 10,
      concurrency: 1,
    },
  });
});

after(() => app.close());

beforeEach(async () => {
  await services.policyVersions.fromFile(shipped, 'default.yaml', SERVER);
});

const inject = (method: 'GET' | 'POST', url: string, who: Who, payload?: Record<string, unknown>) =>
  app.inject({ method, url, payload, headers: who === 'anonymous' ? {} : sessionHeaders(context.sessions[who]) });

const reworded = (text = 'A draft stays inside; nobody outside sees it.') =>
  shipped.replace('A draft is not sent; nobody outside sees it.', text);

test('GET /api/policy/catalog exposes built-in + n8n action types, target fields, roles, and solo-admin governance state', async () => {
  const res = await inject('GET', '/api/policy/catalog', 'auditor');
  assert.equal(res.statusCode, 200, res.body);
  const view = res.json<PolicyCatalogView>();

  assert.equal(view.activeAdminCount, 1);
  assert.equal(view.directActivationAllowed, true);
  assert.equal(view.directActivationForced, false);
  assert.deepEqual(view.managedRoleIds, ['planner', 'implementer']);

  const gitPush = view.actionTypes.find((entry) => entry.type === 'git.push');
  assert.deepEqual(gitPush?.targetFields, ['repo', 'branch']);

  const crmSync = view.actionTypes.find((entry) => entry.type === 'crm.sync');
  assert.ok(crmSync);
  assert.equal(crmSync.connectorId, 'n8n');
  assert.deepEqual(crmSync.targetFields, ['accountId']);

  // Adding a second active admin switches governance to multi-admin four-eyes; disabling restores solo-admin.
  await createUser(context.pool, { id: 'admin2', displayName: 'Second Admin', role: 'admin', passwordHash, by: TEST_SETUP });
  const multi = (await inject('GET', '/api/policy/catalog', 'auditor')).json<PolicyCatalogView>();
  assert.equal(multi.activeAdminCount, 2);
  assert.equal(multi.directActivationAllowed, false);

  await setUserStatus(context.pool, 'admin2', 'disabled', TEST_SETUP);
  const soloAgain = (await inject('GET', '/api/policy/catalog', 'auditor')).json<PolicyCatalogView>();
  assert.equal(soloAgain.activeAdminCount, 1);
  assert.equal(soloAgain.directActivationAllowed, true);
});

test('POST /api/policy/validate catches syntax errors, lowered policy.change bar, shadowed rules, and ungranted managed roles', async () => {
  assert.equal((await inject('POST', '/api/policy/validate', 'approver', { source: shipped })).statusCode, 403);
  assert.equal((await inject('POST', '/api/policy/validate', 'anonymous', { source: shipped })).statusCode, 401);

  const ok = (await inject('POST', '/api/policy/validate', 'admin', { source: shipped })).json<PolicyValidationResult>();
  assert.equal(ok.valid, true);
  assert.equal(ok.version, parsePolicy(shipped).version);
  assert.deepEqual(ok.shadowedRules, []);
  assert.deepEqual(ok.warnings, []);

  const syntax = (await inject('POST', '/api/policy/validate', 'admin', { source: 'id: [broken' })).json<PolicyValidationResult>();
  assert.equal(syntax.valid, false);
  assert.match(syntax.error ?? '', /Invalid YAML/);

  const lowered = shipped.replace(/- match: policy\.change\n {4}tier: T3/, '- match: policy.change\n    tier: T2');
  const guardFail = (await inject('POST', '/api/policy/validate', 'admin', { source: lowered })).json<PolicyValidationResult>();
  assert.equal(guardFail.valid, false);
  assert.match(guardFail.error ?? '', /policy\.change must stay T3/);

  const shadowedSource = shipped.replace('rules:\n', 'rules:\n  - { match: "mail.*", tier: T2, reason: All mail. }\n');
  const shadowRes = (await inject('POST', '/api/policy/validate', 'admin', { source: shadowedSource })).json<PolicyValidationResult>();
  assert.equal(shadowRes.valid, true);
  assert.ok(shadowRes.shadowedRules.some((entry) => entry.rule === 'mail.send' || entry.rule === 'mail.draft'));

  const draft = parsePolicyDraft(shipped);
  assert.ok(draft.agents);
  const withoutPlanner = applyPolicyDraft(shipped, {
    ...draft,
    agents: { ...draft.agents, planner: { may: [] } },
  });
  const warnRes = (await inject('POST', '/api/policy/validate', 'admin', { source: withoutPlanner })).json<PolicyValidationResult>();
  assert.equal(warnRes.valid, true);
  assert.equal(warnRes.warnings.length, 1);
  assert.equal(warnRes.warnings[0]?.kind, 'ungranted_role');
  assert.equal(warnRes.warnings[0]?.agentId, 'planner');
});

test('POST /api/policy/activate allows solo-admin direct activation with audit log, rejects stale replaces and non-admins', async () => {
  const active = await services.policyVersions.active();
  assert.ok(active);

  assert.equal(
    (await inject('POST', '/api/policy/activate', 'approver', { source: reworded(), replaces: active.seq, reason: 'Try.' })).statusCode,
    403,
  );
  assert.equal(
    (await inject('POST', '/api/policy/activate', 'anonymous', { source: reworded(), replaces: active.seq, reason: 'Try.' })).statusCode,
    401,
  );

  // Blank reason and no-op change are rejected with 400.
  assert.equal(
    (await inject('POST', '/api/policy/activate', 'admin', { source: reworded(), replaces: active.seq, reason: '   ' })).statusCode,
    400,
  );
  assert.equal(
    (await inject('POST', '/api/policy/activate', 'admin', { source: shipped, replaces: active.seq, reason: 'Same.' })).statusCode,
    400,
  );

  const activatedRes = await inject('POST', '/api/policy/activate', 'admin', {
    source: reworded(),
    replaces: active.seq,
    reason: 'Clarify mail.draft wording in solo mode.',
  });
  assert.equal(activatedRes.statusCode, 201, activatedRes.body);
  const activated = activatedRes.json<PolicyVersionWithSource>();
  assert.equal(activated.seq, active.seq + 1);
  assert.deepEqual(activated.activatedBy, { type: 'human', id: 'admin' });
  assert.equal(activated.reason, 'Clarify mail.draft wording in solo mode.');

  // Stale replaces returns 409 ConflictError.
  const staleRes = await inject('POST', '/api/policy/activate', 'admin', {
    source: reworded('Another change.'),
    replaces: active.seq,
    reason: 'Stale base.',
  });
  assert.equal(staleRes.statusCode, 409);

  const auditEntry = (await api.auditEntries()).filter((e) => e.eventType === 'policy.activated').at(-1);
  assert.deepEqual(auditEntry?.actor, { type: 'human', id: 'admin' });
  assert.equal(auditEntry?.policyVersion, activated.version);
});

test('POST /api/policy/activate refuses multi-admin teams unless TRIMTAB_POLICY_DIRECT_ACTIVATE=on', async () => {
  await createUser(context.pool, { id: 'admin2', displayName: 'Second Admin', role: 'admin', passwordHash, by: TEST_SETUP });
  const active = await services.policyVersions.active();
  assert.ok(active);

  const blocked = await inject('POST', '/api/policy/activate', 'admin', {
    source: reworded(),
    replaces: active.seq,
    reason: 'Attempt bypass.',
  });
  assert.equal(blocked.statusCode, 403);
  assert.match(blocked.json<{ error: string }>().error, /four-eyes/);

  // Explicit opt-in for setup/dev environments permits direct activation even with multiple active admins.
  const optInApp = buildApp({
    pool: context.pool,
    policy: new StoredPolicy(context.pool),
    config: { ...loadConfig({}), policyDirectActivate: true },
  });
  try {
    const allowed = await optInApp.inject({
      method: 'POST',
      url: '/api/policy/activate',
      headers: sessionHeaders(context.sessions.admin),
      payload: { source: reworded(), replaces: active.seq, reason: 'Dev override.' },
    });
    assert.equal(allowed.statusCode, 201, allowed.body);
    assert.equal((await optInApp.inject({ method: 'GET', url: '/api/policy/catalog', headers: sessionHeaders(context.sessions.auditor) })).json<PolicyCatalogView>().directActivationForced, true);
  } finally {
    await optInApp.close();
  }
});

test('POST /api/policy/versions/:seq/rollback activates directly in solo mode and proposes T3 in multi-admin mode', async () => {
  const v1 = await services.policyVersions.active();
  assert.ok(v1);

  const v2Res = await inject('POST', '/api/policy/activate', 'admin', {
    source: reworded('Temporary draft rule.'),
    replaces: v1.seq,
    reason: 'Temporary edit.',
  });
  assert.equal(v2Res.statusCode, 201);

  // Solo mode: 1-click rollback activates immediately.
  const soloRollback = await inject('POST', `/api/policy/versions/${v1.seq}/rollback`, 'admin');
  assert.equal(soloRollback.statusCode, 201, soloRollback.body);
  const soloBody = soloRollback.json<PolicyRollbackResult>();
  assert.equal(soloBody.mode, 'activated');
  assert.equal(soloBody.version.version, v1.version);
  assert.equal(soloBody.version.reason, `Rollback to version ${v1.seq}`);

  // Rolling back to an identical version is refused.
  assert.equal((await inject('POST', `/api/policy/versions/${v1.seq}/rollback`, 'admin')).statusCode, 400);
  // Unknown version is 404.
  assert.equal((await inject('POST', '/api/policy/versions/9999/rollback', 'admin')).statusCode, 404);

  // Multi-admin mode: rollback proposes a T3 policy.change action instead.
  await createUser(context.pool, { id: 'admin2', displayName: 'Second Admin', role: 'admin', passwordHash, by: TEST_SETUP });
  const v2Seq = v2Res.json<PolicyVersionWithSource>().seq;
  const multiRollback = await inject('POST', `/api/policy/versions/${v2Seq}/rollback`, 'admin', {});
  assert.equal(multiRollback.statusCode, 201, multiRollback.body);
  const multiBody = multiRollback.json<PolicyRollbackResult>();
  assert.equal(multiBody.mode, 'proposed');
  assert.equal(multiBody.action.type, 'policy.change');
  assert.equal(multiBody.action.riskTier, 'T3');
  assert.equal(multiBody.action.status, 'queued');
  assert.equal(multiBody.action.reason, `Rollback to version ${v2Seq}`);
});
