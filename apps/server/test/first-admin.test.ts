import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { Services } from '../src/services/index.ts';
import { apiClient, useTestApp } from './helpers.ts';

let services: Services | null = null;
const context = useTestApp({
  onReady: async (defaultServices) => {
    services = defaultServices;
  },
});
const api = apiClient(context);

const PASSWORD = 'a long enough password';
const create = (body: Record<string, unknown>) =>
  api.inject({ method: 'POST', url: '/api/auth/first-admin', payload: { id: 'alex', displayName: 'Alex', password: PASSWORD, ...body } }, 'anonymous');

/** A fresh installation: nobody has an account yet. */
beforeEach(async () => {
  await context.pool.query('TRUNCATE users CASCADE');
  await context.app.ready();
});

function issued(): string {
  assert.ok(services, 'the app hands its default services to onReady');
  return services.firstAdmin.issueCode();
}

test('on a fresh installation, the first admin is created with the setup code and logged in at once', async () => {
  assert.deepEqual((await api.inject({ method: 'GET', url: '/api/auth/first-admin' }, 'anonymous')).json(), { needed: true });
  const code = issued();

  const created = await create({ setupCode: code });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal(created.json<{ user: { id: string; role: string } }>().user.role, 'admin');
  assert.ok(created.cookies.some((cookie) => cookie.name.startsWith('trimtab_session')), 'logged in');
  assert.deepEqual((await api.inject({ method: 'GET', url: '/api/auth/first-admin' }, 'anonymous')).json(), { needed: false });

  const entry = await context.pool.query("SELECT actor_type, actor_id FROM audit_entries WHERE event_type = 'user.created' AND subject_id = 'alex'");
  assert.deepEqual(entry.rows, [{ actor_type: 'system', actor_id: 'setup' }]);
});

test('without the right setup code, nothing is created', async () => {
  issued();
  const refused = await create({ setupCode: 'tsc_guessed' });
  assert.equal(refused.statusCode, 401);
  assert.deepEqual((await api.inject({ method: 'GET', url: '/api/auth/first-admin' }, 'anonymous')).json(), { needed: true });
});

test('the setup code works once: once someone has an account, it is closed for good', async () => {
  const code = issued();
  assert.equal((await create({ setupCode: code })).statusCode, 201);
  assert.equal((await create({ setupCode: code, id: 'mallory' })).statusCode, 401, 'the code is used up');

  const late = issued();
  const second = await create({ setupCode: late, id: 'mallory' });
  assert.equal(second.statusCode, 409, 'a new code does not open it again');
});

test('the first admin needs a password long enough', async () => {
  const short = await create({ setupCode: issued(), password: 'short' });
  assert.equal(short.statusCode, 400);
});
