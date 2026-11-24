import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { User } from '@trimtab/core';
import { SESSION_COOKIE } from '../src/routes/auth.ts';
import { apiClient, sessionHeaders, TEST_PASSWORD, TEST_SETUP, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

async function login(userId: string, password: string) {
  return context.app.inject({ method: 'POST', url: '/api/auth/login', payload: { userId, password } });
}

function sessionCookie(res: Awaited<ReturnType<typeof login>>) {
  return res.cookies.find((c) => c.name === SESSION_COOKIE);
}

async function failedLoginReasons(): Promise<string[]> {
  return (await api.auditEntries()).filter((e) => e.eventType === 'user.login_failed').map((e) => String(e.payload.reason));
}

test('logging in sets an HttpOnly, SameSite=Strict session cookie that identifies the user', async () => {
  const res = await login('approver', TEST_PASSWORD);
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.json<{ user: User }>().user.id, 'approver');
  const cookie = sessionCookie(res);
  assert.ok(cookie?.value.startsWith('tts_'));
  assert.equal(cookie?.httpOnly, true);
  assert.equal(cookie?.sameSite, 'Strict');
  assert.equal(cookie?.path, '/');

  const session = await context.app.inject({ method: 'GET', url: '/api/auth/session', headers: sessionHeaders(cookie!.value) });
  assert.equal(session.json<{ user: User }>().user.id, 'approver');
  assert.equal((await api.auditEntries()).at(-1)?.eventType, 'user.login');
});

test('user ids are case-insensitive at login', async () => {
  assert.equal((await login('  Approver ', TEST_PASSWORD)).statusCode, 200);
});

test('wrong passwords and unknown users get the same answer; the log knows the difference', async () => {
  const wrong = await login('approver', 'not the password');
  const unknown = await login('nobody', 'whatever');
  assert.equal(wrong.statusCode, 401);
  assert.equal(unknown.statusCode, 401);
  assert.deepEqual(wrong.json(), unknown.json());
  assert.equal(sessionCookie(wrong), undefined);
  assert.deepEqual(await failedLoginReasons(), ['wrong_password', 'unknown_user']);
});

test('ten failed attempts lock the account for a while, even against the right password', async () => {
  for (let i = 0; i < 10; i += 1) assert.equal((await login('auditor', 'wrong')).statusCode, 401);
  assert.equal((await login('auditor', TEST_PASSWORD)).statusCode, 401);
  const reasons = await failedLoginReasons();
  assert.equal(reasons.at(-1), 'locked');
  const lastWrong = (await api.auditEntries()).filter((e) => e.eventType === 'user.login_failed').at(-2);
  assert.equal(lastWrong?.payload.nowLocked, true);

  await context.services.users.resetPassword('auditor', TEST_SETUP);
  const reset = await context.pool.query<{ locked_until: Date | null }>(`SELECT locked_until FROM users WHERE id = 'auditor'`);
  assert.equal(reset.rows[0]?.locked_until, null, 'a reset unlocks the account');
});

test('logging out ends the session', async () => {
  const cookie = sessionCookie(await login('auditor', TEST_PASSWORD))!.value;
  const out = await context.app.inject({ method: 'POST', url: '/api/auth/logout', headers: sessionHeaders(cookie) });
  assert.equal(out.statusCode, 200);
  assert.equal(sessionCookie(out)?.value, '', 'the cookie is cleared');
  const after = await context.app.inject({ method: 'GET', url: '/api/auth/session', headers: sessionHeaders(cookie) });
  assert.equal(after.statusCode, 401);
  assert.equal((await api.auditEntries()).at(-1)?.eventType, 'user.logout');
});

test('expired sessions are refused', async () => {
  await context.pool.query(`UPDATE sessions SET expires_at = now() - interval '1 minute' WHERE user_id = 'auditor'`);
  assert.equal((await api.inject({ method: 'GET', url: '/api/cases' }, 'auditor')).statusCode, 401);
});

test('a forged or garbled session cookie is treated as logged out', async () => {
  for (const value of ['tts_forged', 'garbage']) {
    const res = await context.app.inject({ method: 'GET', url: '/api/cases', headers: sessionHeaders(value) });
    assert.equal(res.statusCode, 401);
  }
  assert.equal((await context.app.inject({ method: 'GET', url: '/api/health', headers: sessionHeaders('garbage') })).statusCode, 200);
});

test('state-changing requests from browsers need the CSRF header', async () => {
  const opened = await api.openCase();
  const withoutHeader = await context.app.inject({
    method: 'POST',
    url: '/api/cases',
    headers: { cookie: `${SESSION_COOKIE}=${context.sessions.approver}` },
    payload: { title: 'Cross-site attempt' },
  });
  assert.equal(withoutHeader.statusCode, 403);
  assert.match(withoutHeader.json<{ error: string }>().error, /x-trimtab-request/);
  assert.equal((await context.app.inject({ method: 'GET', url: `/api/cases/${opened.id}`, headers: { cookie: `${SESSION_COOKIE}=${context.sessions.auditor}` } })).statusCode, 200);
});

test('roles build on each other: auditors read, approvers decide, admins manage', async () => {
  for (const who of ['auditor', 'approver', 'admin'] as const) {
    assert.equal((await api.inject({ method: 'GET', url: '/api/audit' }, who)).statusCode, 200, who);
  }
  assert.equal((await api.inject({ method: 'GET', url: '/api/users' }, 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'GET', url: '/api/users' }, 'admin')).statusCode, 200);
});

test('admins create users; the password is returned once and works', async () => {
  const res = await api.inject({ method: 'POST', url: '/api/users', payload: { id: 'jane', displayName: 'Jane Doe', role: 'approver' } });
  assert.equal(res.statusCode, 201, res.body);
  const { user, password } = res.json<{ user: User; password: string }>();
  assert.deepEqual([user.id, user.role, user.status], ['jane', 'approver', 'active']);
  assert.ok(password.length >= 12);
  assert.ok(!(await api.inject({ method: 'GET', url: '/api/users' })).body.includes(password));
  assert.equal((await login('jane', password)).statusCode, 200);

  const duplicate = await api.inject({ method: 'POST', url: '/api/users', payload: { id: 'jane', displayName: 'J', role: 'auditor' } });
  assert.equal(duplicate.statusCode, 409);
  const created = (await api.auditEntries()).find((e) => e.eventType === 'user.created' && e.subject.id === 'jane');
  assert.deepEqual(created?.actor, { type: 'human', id: 'admin' });
});

test('changing a role and disabling a user take effect at once', async () => {
  const promoted = await api.inject({ method: 'PATCH', url: '/api/users/auditor', payload: { role: 'approver' } });
  assert.equal(promoted.json<User>().role, 'approver');

  const disabled = await api.inject({ method: 'PATCH', url: '/api/users/approver', payload: { status: 'disabled' } });
  assert.equal(disabled.json<User>().status, 'disabled');
  assert.equal((await api.inject({ method: 'GET', url: '/api/cases' }, 'approver')).statusCode, 401, 'their session ended');
  assert.equal((await login('approver', TEST_PASSWORD)).statusCode, 401);
  assert.deepEqual((await failedLoginReasons()).at(-1), 'disabled');

  await api.inject({ method: 'PATCH', url: '/api/users/approver', payload: { status: 'active' } });
  assert.equal((await login('approver', TEST_PASSWORD)).statusCode, 200);
  assert.equal((await api.inject({ method: 'PATCH', url: '/api/users/approver', payload: { role: 'x' } })).statusCode, 400);
  assert.equal((await api.inject({ method: 'PATCH', url: '/api/users/approver', payload: {} })).statusCode, 400);
});

test('the last active admin cannot be demoted or disabled', async () => {
  const demote = await api.inject({ method: 'PATCH', url: '/api/users/admin', payload: { role: 'approver' } });
  assert.equal(demote.statusCode, 409);
  const disable = await api.inject({ method: 'PATCH', url: '/api/users/admin', payload: { status: 'disabled' } });
  assert.equal(disable.statusCode, 409);

  await api.inject({ method: 'PATCH', url: '/api/users/approver', payload: { role: 'admin' } });
  assert.equal((await api.inject({ method: 'PATCH', url: '/api/users/admin', payload: { role: 'approver' } })).statusCode, 200);
});

test('users change their own password; their other sessions end, this one stays', async () => {
  const other = sessionCookie(await login('auditor', TEST_PASSWORD))!.value;
  const change = (currentPassword: string, newPassword: string) =>
    api.inject({ method: 'POST', url: '/api/auth/password', payload: { currentPassword, newPassword } }, 'auditor');

  assert.equal((await change('wrong', 'a new long password')).statusCode, 401);
  assert.equal((await change(TEST_PASSWORD, 'short')).statusCode, 400);
  assert.equal((await change(TEST_PASSWORD, 'a new long password')).statusCode, 200);

  assert.equal((await api.inject({ method: 'GET', url: '/api/cases' }, 'auditor')).statusCode, 200, 'this session stays');
  assert.equal((await context.app.inject({ method: 'GET', url: '/api/cases', headers: sessionHeaders(other) })).statusCode, 401);
  assert.equal((await login('auditor', 'a new long password')).statusCode, 200);
  assert.equal((await api.auditEntries()).some((e) => e.eventType === 'user.password_changed'), true);
});

test('admins reset passwords; the old one stops working', async () => {
  const res = await api.inject({ method: 'POST', url: '/api/users/auditor/reset-password' });
  const { password } = res.json<{ password: string }>();
  assert.equal((await login('auditor', TEST_PASSWORD)).statusCode, 401);
  assert.equal((await login('auditor', password)).statusCode, 200);
  const reset = (await api.auditEntries()).find((e) => e.eventType === 'user.password_reset');
  assert.deepEqual(reset?.actor, { type: 'human', id: 'admin' });
});

test('the audit chain stays intact through all of this', async () => {
  await login('approver', TEST_PASSWORD);
  await login('approver', 'wrong');
  assert.equal((await api.verify()).ok, true);
});
