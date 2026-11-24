import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { humanOf, requireRole, SESSION_COOKIE } from './auth.ts';
import { CONTACT_BODY, type ContactBody } from './user-routes.ts';

export interface AuthRoutesOptions {
  services: Services;
  /** Send the session cookie only over HTTPS. Required when the console is reachable beyond localhost. */
  secureCookies: boolean;
}

interface LoginBody {
  userId: string;
  password: string;
}

interface PasswordBody {
  currentPassword: string;
  newPassword: string;
}

const LOGIN_BODY = {
  type: 'object',
  required: ['userId', 'password'],
  additionalProperties: false,
  properties: {
    userId: { type: 'string', minLength: 1, maxLength: 100 },
    password: { type: 'string', minLength: 1, maxLength: 1000 },
  },
} as const;

const PASSWORD_BODY = {
  type: 'object',
  required: ['currentPassword', 'newPassword'],
  additionalProperties: false,
  properties: {
    currentPassword: { type: 'string', minLength: 1, maxLength: 1000 },
    newPassword: { type: 'string', minLength: 1, maxLength: 1000 },
  },
} as const;

/** Login, logout, the current session and changing one's own password. */
export const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (api, { services, secureCookies }) => {
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'strict', secure: secureCookies } as const;

  api.post<{ Body: LoginBody }>('/auth/login', { schema: { body: LOGIN_BODY } }, async (request, reply) => {
    const session = await services.auth.login(request.body.userId.trim().toLowerCase(), request.body.password);
    reply.setCookie(SESSION_COOKIE, session.token, { ...cookieOptions, expires: session.expiresAt });
    return { user: session.user, expiresAt: session.expiresAt.toISOString() };
  });

  api.get('/auth/session', { onRequest: requireRole('auditor') }, async (request) => ({ user: humanOf(request).user }));

  api.post('/auth/logout', { onRequest: requireRole('auditor') }, async (request, reply) => {
    const { user, sessionToken } = humanOf(request);
    await services.auth.logout(sessionToken, user);
    reply.clearCookie(SESSION_COOKIE, cookieOptions);
    return { ok: true };
  });

  api.post<{ Body: ContactBody }>(
    '/auth/contact',
    { schema: { body: CONTACT_BODY }, onRequest: requireRole('auditor') },
    async (request) => {
      const { user } = humanOf(request);
      return services.users.setContact(user.id, request.body, actorOf(user));
    },
  );

  api.post<{ Body: PasswordBody }>(
    '/auth/password',
    { schema: { body: PASSWORD_BODY }, onRequest: requireRole('auditor') },
    async (request) => {
      const { user, sessionToken } = humanOf(request);
      await services.auth.changePassword(user, sessionToken, request.body.currentPassword, request.body.newPassword);
      return { ok: true };
    },
  );
};
