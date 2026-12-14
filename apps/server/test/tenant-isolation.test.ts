import assert from 'node:assert/strict';
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { SERVER, type Action, type Case, type IncidentDetail, type User } from '@trimtab/core';
import { createUser, Installation, listSettings, saveSettings, recordLoginSuccess } from '@trimtab/db';
import { resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { bindingOf, SecretBox } from '../src/settings/secret-box.ts';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { CSRF_HEADER, sessionCookieOf, TENANT_HEADER } from '../src/routes/auth.ts';
import { hashPassword, hashToken, newToken } from '../src/services/secrets.ts';
import { createServices, StoredPolicy, type Services } from '../src/services/index.ts';
import { servicesForTenant } from '../src/tenant-services.ts';
import { TEST_PASSWORD, TEST_SETUP } from './helpers.ts';

process.env.TRIMTAB_PASSWORD_HASH_COST = '14';

let installation: Installation;
let app: FastifyInstance;
/** Every API route as registered, to call each one from the wrong tenant. */
const routes: { method: string; url: string }[] = [];

interface TenantFixture {
  id: string;
  session: string;
  agentToken: string;
  caseId: string;
  action: Action;
  incidentId: string;
}
const tenants: Record<'default' | 'acme', TenantFixture> = {} as never;
let passwordHash: string;

before(async () => {
  installation = new Installation(testDatabaseUrl());
  passwordHash = await hashPassword(TEST_PASSWORD);
});
after(async () => {
  await app?.close();
  await installation.end();
});

async function inject(tenant: 'default' | 'acme', options: InjectOptions, as: 'person' | 'agent' = 'person') {
  const fixture = tenants[tenant];
  const headers =
    as === 'agent'
      ? { authorization: `Bearer ${fixture.agentToken}` }
      : { cookie: `${sessionCookieOf(fixture.id)}=${fixture.session}`, [TENANT_HEADER]: fixture.id, [CSRF_HEADER]: '1' };
  return app.inject({ ...options, headers: { ...headers, ...options.headers } });
}

beforeEach(async () => {
  await resetDatabase(installation.pool('default'));
  await installation.migrate();
  await installation.createTenant({ id: 'acme', name: 'Acme Corp', by: TEST_SETUP });
  await app?.close();
  routes.length = 0;
  app = buildApp({ pool: installation.pool('default'), policy: new StoredPolicy(installation.pool('default')), installation, mcp: { executionWaitMs: 0 } });
  app.addHook('onRoute', (route) => {
    for (const method of [route.method].flat()) if (route.url.startsWith('/api/') && method !== 'HEAD') routes.push({ method, url: route.url });
  });
  await app.ready();

  const source = await readFile(loadConfig({}).policyFile, 'utf8');
  for (const id of ['default', 'acme'] as const) {
    const pool = installation.pool(id);
    const services = setupServices(id);
    await services.policyVersions.fromFile(source, 'default.yaml', SERVER);
    await createUser(pool, { id: 'admin', displayName: `Admin of ${id}`, role: 'admin', passwordHash, by: TEST_SETUP });
    const session = newToken('tts_', id);
    await recordLoginSuccess(pool, { userId: 'admin', sessionTokenHash: hashToken(session), expiresAt: new Date(Date.now() + 3600_000) });
    const { token } = await services.agents.register('clarifier', `Clarifier of ${id}`, TEST_SETUP);
    tenants[id] = { id, session, agentToken: token, caseId: '', action: undefined as never, incidentId: '' };

    const opened = await inject(id, { method: 'POST', url: '/api/cases', payload: { title: `Request of ${id}`, source: 'mail' } });
    assert.equal(opened.statusCode, 201, opened.body);
    tenants[id].caseId = opened.json<Case>().id;
    const proposed = await inject(
      id,
      {
        method: 'POST',
        url: '/api/actions',
        payload: {
          caseId: tenants[id].caseId,
          type: 'mail.send',
          target: { to: `customer@${id}.test` },
          payload: { subject: 'A question', body: 'Which columns?' },
          reason: 'Unclear.',
        },
      },
      'agent',
    );
    assert.equal(proposed.statusCode, 201, proposed.body);
    tenants[id].action = proposed.json<Action>();
    const incident = await inject(id, { method: 'POST', url: '/api/incidents', payload: { title: `Trouble at ${id}`, caseIds: [tenants[id].caseId] } });
    tenants[id].incidentId = incident.json<IncidentDetail>().id;
  }
});

/** Services on a tenant's pool, for setting it up; the app builds its own on the same data. */
function setupServices(id: string): Services {
  return createServices(installation.pool(id), new StoredPolicy(installation.pool(id)), { tenantId: id });
}

test('tokens and sessions name their tenant; the default tenant keeps the old form', () => {
  assert.match(tenants.acme.agentToken, /^tt_acme\.[A-Za-z0-9_-]{43}$/);
  assert.match(tenants.default.agentToken, /^tt_[A-Za-z0-9_-]{43}$/);
});

test('each tenant sees its own cases, actions, incidents, agents, people and audit log, and nothing of the other', async () => {
  for (const [own, other] of [
    ['default', 'acme'],
    ['acme', 'default'],
  ] as const) {
    const mine = tenants[own];
    const theirs = tenants[other];
    const get = async (url: string) => {
      const res = await inject(own, { method: 'GET', url });
      assert.equal(res.statusCode, 200, `${own} GET ${url}: ${res.body}`);
      return res.body;
    };
    const lists = [await get('/api/cases'), await get('/api/actions'), await get('/api/incidents'), await get('/api/agents'), await get('/api/users'), await get('/api/audit')];
    const all = lists.join('\n');
    assert.ok(all.includes(mine.caseId) && all.includes(mine.action.id) && all.includes(mine.incidentId), `${own} sees its own`);
    for (const id of [theirs.caseId, theirs.action.id, theirs.incidentId, `Admin of ${other}`, `Clarifier of ${other}`, `customer@${other}.test`]) {
      assert.equal(all.includes(id), false, `${own} must not see ${id}`);
    }
    // Asking for the other tenant's things by id finds nothing.
    for (const url of [`/api/cases/${theirs.caseId}`, `/api/actions/${theirs.action.id}`, `/api/incidents/${theirs.incidentId}`]) {
      assert.equal((await inject(own, { method: 'GET', url })).statusCode, 404, `${own} GET ${url}`);
    }
    assert.equal((await inject(own, { method: 'POST', url: `/api/actions/${theirs.action.id}/approve`, payload: { revision: theirs.action.revision } })).statusCode, 404);
  }
  assert.equal((await installation.pool('default').query("SELECT 1 FROM actions WHERE status = 'queued'")).rowCount, 1, 'nothing was decided');
});

test('external execution ids are isolated by the reporting credential even with a conflicting tenant header', async () => {
  const path = (id: string) => `/api/cases/${id}/external-runs`;
  const send = (tenant: 'default' | 'acme', caseId: string) => inject(tenant, {
    method: 'POST', url: path(caseId), headers: { [TENANT_HEADER]: 'default' },
    payload: { executionId: 'n8n:123', attempt: 1, sequence: 1, status: 'running', stage: tenant },
  }, 'agent');
  assert.equal((await send('default', tenants.default.caseId)).json().recorded, true);
  assert.equal((await send('acme', tenants.default.caseId)).statusCode, 404);
  assert.equal((await inject('acme', { method: 'GET', url: path(tenants.default.caseId) })).statusCode, 404);
  assert.equal((await send('acme', tenants.acme.caseId)).json().recorded, true);
  for (const id of ['default', 'acme'] as const) {
    const res = await inject(id, { method: 'GET', url: path(tenants[id].caseId) });
    assert.equal(res.json()[0].stage, id);
  }
});

test('a step claim uses only the tenant of the registered reporter', async () => {
  const claim = (tenant: 'default' | 'acme', caseId: string) => inject(tenant, {
    method: 'POST', url: `/api/cases/${caseId}/external-claims`, headers: { [TENANT_HEADER]: 'default' },
    payload: { step: 'implementation', requestRevision: 1, executionId: 'n8n:1234', attempt: 1 },
  }, 'agent');
  assert.equal((await claim('default', tenants.default.caseId)).json().outcome, 'start');
  assert.equal((await claim('acme', tenants.default.caseId)).statusCode, 404);
  assert.equal((await claim('acme', tenants.acme.caseId)).json().outcome, 'start');
});

test('every route, called by the other tenant with this tenant ids, finds or changes nothing of it', async () => {
  const theirs = tenants.default;
  const ids: Record<string, string> = {
    cases: theirs.caseId,
    actions: theirs.action.id,
    incidents: theirs.incidentId,
    runs: '00000000-0000-4000-8000-000000000000',
    agents: 'clarifier',
    users: 'admin',
    versions: '1',
  };
  const secrets = [theirs.caseId, theirs.action.id, theirs.incidentId, 'Admin of default', 'Clarifier of default', 'customer@default.test'];
  assert.ok(routes.length > 40, `found ${routes.length} routes`);
  const lastSeq = async () => Number((await installation.pool('default').query<{ seq: string }>('SELECT max(seq) AS seq FROM audit_entries')).rows[0]?.seq);
  const before = await lastSeq();
  for (const route of routes) {
    if (['/api/auth/login', '/api/health', '/api/auth/tenants'].includes(route.url)) continue;
    const url = route.url.replace(/\/([a-z-]+)\/:(id|seq)/g, (_, resource: string) => `/${resource}/${ids[resource] ?? ids.cases}`);
    const res = await inject('acme', { method: route.method as InjectOptions['method'], url, payload: route.method === 'GET' ? undefined : {} });
    const leaked = secrets.filter((secret) => res.body.includes(secret));
    assert.deepEqual(leaked, [], `${route.method} ${url} answered ${res.statusCode} with the other tenant's data`);
  }
  assert.equal(await lastSeq(), before, 'the other tenant changed nothing here');
});

test('a session counts only in its own tenant; logging in to the other tenant needs its own account', async () => {
  // The default tenant's cookie sent while asking for acme: not logged in there.
  const crossed = await app.inject({
    method: 'GET',
    url: '/api/cases',
    headers: { cookie: `${sessionCookieOf('default')}=${tenants.default.session}`, [TENANT_HEADER]: 'acme' },
  });
  assert.equal(crossed.statusCode, 401);
  // A token for one tenant placed in the other tenant's cookie doesn't count either.
  const swapped = await app.inject({
    method: 'GET',
    url: '/api/cases',
    headers: { cookie: `${sessionCookieOf('acme')}=${tenants.default.session}`, [TENANT_HEADER]: 'acme' },
  });
  assert.equal(swapped.statusCode, 401);
  // An agent's token decides its tenant; a header can't move it elsewhere.
  const agent = await inject(
    'acme',
    {
      method: 'POST',
      url: '/api/actions',
      headers: { [TENANT_HEADER]: 'default' },
      payload: { caseId: tenants.default.caseId, type: 'mail.send', target: { to: 'x@acme.test' }, payload: { subject: 'S', body: 'B' }, reason: 'R.' },
    },
    'agent',
  );
  assert.equal(agent.statusCode, 404, agent.body);

  const login = (tenant: string | undefined, password = TEST_PASSWORD) =>
    app.inject({ method: 'POST', url: '/api/auth/login', payload: { ...(tenant ? { tenant } : {}), userId: 'admin', password } });
  for (const tenant of ['nobody', 'Not a tenant']) {
    const res = await login(tenant);
    assert.deepEqual([res.statusCode, res.json<{ error: string }>().error], [401, 'Invalid user id or password'], tenant);
  }
  const acme = await login('acme');
  assert.equal(acme.statusCode, 200, acme.body);
  assert.deepEqual(acme.json<{ user: User; tenant: unknown }>().tenant, { id: 'acme', name: 'Acme Corp' });
  const cookie = acme.cookies.find((candidate) => candidate.name === 'trimtab_session.acme');
  assert.ok(cookie, 'acme has a cookie of its own');

  const sessions = await app.inject({
    method: 'GET',
    url: '/api/auth/tenants',
    headers: { cookie: `${sessionCookieOf('default')}=${tenants.default.session}; trimtab_session.acme=${cookie.value}` },
  });
  assert.deepEqual(
    sessions.json<{ tenant: { id: string } }[]>().map((session) => session.tenant.id),
    ['acme', 'default'],
  );
});

test('each tenant has its own audit chain, and both verify', async () => {
  for (const id of ['default', 'acme'] as const) {
    const res = await inject(id, { method: 'GET', url: '/api/audit/verify' });
    assert.equal(res.statusCode, 200, res.body);
    assert.equal(res.json<{ ok: boolean }>().ok, true, id);
  }
});

test('services built for a tenant outside the server, as the CLI does, issue tokens that name it', async () => {
  const { token } = await servicesForTenant(installation, 'acme').agents.register('cli-made', 'Registered like the CLI does', TEST_SETUP);
  assert.match(token, /^tt_acme\./);
  const res = await app.inject({ method: 'POST', url: '/api/cases', headers: { authorization: `Bearer ${token}` }, payload: { title: 'From the CLI agent', source: 'mail' } });
  assert.equal(res.statusCode, 201, res.body);
  const found = await installation.pool('acme').query("SELECT 1 FROM cases WHERE title = 'From the CLI agent'");
  assert.equal(found.rowCount, 1, 'the case is in acme');
});

test('gateway login requires MFA, tenant binding and a fresh assertion, and locks out password sessions', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const pool = installation.pool('default');
  const gateway = { publicKey, identities: [{ tenant: 'default', subject: 'staff-42', userId: 'admin' }] };
  const trial = buildApp({ pool, installation, policy: new StoredPolicy(pool), gateway });
  try {
    const login = (tenant: string, assertion: string) => trial.inject({
      method: 'POST', url: '/api/auth/login', payload: { tenant, gateway: true },
      headers: { [CSRF_HEADER]: '1', 'x-trimtab-identity': assertion },
    });
    function assertion(mfa: boolean) {
      const body = Buffer.from(JSON.stringify({ tenant: 'default', subject: 'staff-42', mfa, audience: 'trimtab',
        nonce: randomUUID(), expires: Date.now() + 30000 })).toString('base64url');
      return body + '.' + sign(null, Buffer.from(body), privateKey).toString('base64url');
    }
    const token = assertion(true);
    assert.equal((await login('acme', token)).statusCode, 401);
    assert.equal((await login('default', assertion(false))).statusCode, 401);
    const success = await login('default', token);
    assert.equal(success.statusCode, 200, success.body);
    assert.equal((await login('default', token)).statusCode, 401);
    const session = (value: string) => trial.inject({ method: 'GET', url: '/api/auth/session', cookies: { [sessionCookieOf('default')]: value } });
    assert.equal((await session(tenants.default.session)).statusCode, 401);
    const cookie = success.cookies[0]?.value ?? '';
    assert.equal((await session(cookie)).statusCode, 200);
    assert.equal((await session(cookie)).json().gateway, true);
    const asAdmin = { cookies: { [sessionCookieOf('default')]: cookie }, headers: { [CSRF_HEADER]: '1' } };
    const provision = await trial.inject({ method: 'POST', url: '/api/users', ...asAdmin,
      payload: { id: 'guest', displayName: 'New member', role: 'auditor' } });
    assert.equal(provision.statusCode, 201);
    assert.equal(Object.hasOwn(provision.json(), 'password'), false);
    const reset = await trial.inject({ method: 'POST', url: '/api/users/guest/reset-password', ...asAdmin });
    assert.equal(reset.statusCode, 403);
    const change = await trial.inject({ method: 'POST', url: '/api/auth/password', ...asAdmin,
      payload: { currentPassword: TEST_PASSWORD, newPassword: TEST_PASSWORD + '-changed' } });
    assert.equal(change.statusCode, 403);
    const contact = await trial.inject({
      method: 'POST', url: '/api/auth/contact', cookies: { [sessionCookieOf('default')]: cookie },
      headers: { [CSRF_HEADER]: '1' }, payload: { email: null, notifyByEmail: false, slackUserId: 'unverified' },
    });
    assert.equal(contact.statusCode, 400, contact.body);
    const challenge = await trial.inject({
      method: 'POST', url: '/api/auth/chat-links/slack/start', cookies: { [sessionCookieOf('default')]: cookie },
      headers: { [CSRF_HEADER]: '1' },
    });
    assert.equal(challenge.statusCode, 403);
    const catalog = await trial.inject({ method: 'GET', url: '/api/policy/catalog', cookies: { [sessionCookieOf('default')]: cookie } });
    assert.equal(catalog.json().directActivationAllowed, false);
    await setupServices('default').users.create('another', 'Second administrator', 'admin', TEST_SETUP);
    await setupServices('default').users.disable('admin', TEST_SETUP);
    assert.equal((await session(cookie)).statusCode, 401);
    assert.equal((await login('default', assertion(true))).statusCode, 401);
  } finally {
    await trial.close();
  }
});

test('only one server can own the installation, including during maintenance', async () => {
  const other = new Installation(testDatabaseUrl());
  try {
    await other.acquireOwnership(assert.fail);
    await assert.rejects(installation.acquireOwnership(assert.fail), /already owns/);
  } finally {
    await other.end();
  }
  const next = new Installation(testDatabaseUrl());
  await next.acquireOwnership(assert.fail);
  await next.end();
});

test('offline key rotation is atomic across tenants and preserves encrypted values', async () => {
  const owner = new Installation(testDatabaseUrl());
  const current = new SecretBox(Buffer.alloc(32, 1));
  const next = new SecretBox(Buffer.alloc(32, 2));
  try {
    await owner.acquireOwnership(assert.fail);
    for (const id of ['default', 'acme']) {
      const bytes = current.encrypt('synthetic', bindingOf(id, 'TRIMTAB_SMTP_PASSWORD'));
      await saveSettings(owner.pool(id), [{ key: 'TRIMTAB_SMTP_PASSWORD', content: { kind: 'encrypted', bytes } }], TEST_SETUP);
    }
    await assert.rejects(owner.rotateSettings((id, _, bytes) => {
      if (id === 'default') throw new Error('wrong key');
      return Buffer.from(bytes).reverse();
    }), /wrong key/);
    const rotated = await owner.rotateSettings((id, key, bytes) => {
      const binding = bindingOf(id, key);
      return next.encrypt(current.decrypt(bytes, binding), binding);
    });
    assert.equal(rotated, 2);
    for (const id of ['default', 'acme']) {
      const [row] = await listSettings(owner.pool(id));
      assert.ok(row?.content.kind === 'encrypted');
      const { bytes } = row.content;
      assert.equal(next.decrypt(bytes, bindingOf(id, 'TRIMTAB_SMTP_PASSWORD')), 'synthetic');
      assert.throws(() => current.decrypt(bytes, bindingOf(id, 'TRIMTAB_SMTP_PASSWORD')));
    }
  } finally {
    await owner.end();
  }
});
