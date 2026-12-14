import { actorOf, AuthenticationError, CHAT_CHANNELS, DEFAULT_TENANT_ID, isTenantId, NotFoundError, type ChatChannel, type User } from '@trimtab/core';
import { ID_PARAMS, type IdParams } from './schemas.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { tenantOfToken } from '../services/secrets.ts';
import type { TenantServices } from '../tenant-services.ts';
import { humanOf, requireRole, SESSION_COOKIE, sessionCookieOf, servicesOf } from './auth.ts';
import { CONTACT_BODY, type ContactBody } from './user-routes.ts';

export interface AuthRoutesOptions {
  tenants: TenantServices;
  /** Send the session cookie only over HTTPS. Required when the console is reachable beyond localhost. */
  secureCookies: boolean;
}

type LoginBody = { tenant?: string } & (
  | { gateway: true }
  | { gateway?: false; userId: string; password: string }
);

interface PasswordBody {
  currentPassword: string;
  newPassword: string;
}

const LOGIN_BODY = {
  type: 'object',
  oneOf: [{ required: ['userId', 'password'] }, { required: ['gateway'] }],
  additionalProperties: false,
  properties: {
    gateway: { const: true },
    tenant: { type: 'string', maxLength: 40 },
    userId: { type: 'string', minLength: 1, maxLength: 100 },
    password: { type: 'string', minLength: 1, maxLength: 1000 },
  },
} as const;

interface FirstAdminBody {
  setupCode: string;
  id: string;
  displayName: string;
  password: string;
}

const FIRST_ADMIN_BODY = {
  type: 'object',
  required: ['setupCode', 'id', 'displayName', 'password'],
  additionalProperties: false,
  properties: {
    setupCode: { type: 'string', minLength: 1, maxLength: 200 },
    id: { type: 'string', minLength: 1, maxLength: 100 },
    displayName: { type: 'string', minLength: 1, maxLength: 200 },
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

/** A tenant's services for logging in. An unknown tenant gets the same answer as a wrong password. */
async function loginServices(tenants: TenantServices, tenant: string | undefined): Promise<Services> {
  const tenantId = tenant?.trim().toLowerCase() || DEFAULT_TENANT_ID;
  if (!isTenantId(tenantId)) throw new AuthenticationError('Invalid user id or password');
  try {
    return await tenants.get(tenantId);
  } catch (error) {
    if (error instanceof NotFoundError) throw new AuthenticationError('Invalid user id or password');
    throw error;
  }
}

/** The tenant behind a session cookie's name and token, if both agree. */
function cookieTenant(name: string, token: string): string | null {
  if (name !== SESSION_COOKIE && !name.startsWith(`${SESSION_COOKIE}.`)) return null;
  const tenantId = tenantOfToken(token);
  return tenantId !== null && sessionCookieOf(tenantId) === name ? tenantId : null;
}

/**
 * Login, logout, the current session and changing one's own password. A person has an account per
 * tenant and a session cookie per tenant they are logged in to (ADR 0022).
 */
export const authRoutes: FastifyPluginAsync<AuthRoutesOptions> = async (api, { tenants, secureCookies }) => {
  const cookieOptions = { path: '/', httpOnly: true, sameSite: 'strict', secure: secureCookies } as const;

  api.post<{ Body: LoginBody }>('/auth/login', { schema: { body: LOGIN_BODY } }, async (request, reply) => {
    const services = await loginServices(tenants, request.body.tenant);
    const assertion = request.headers['x-trimtab-identity'];
    const session = request.body.gateway
      ? await services.auth.signIn(typeof assertion === 'string' ? assertion : '')
      : await services.auth.login(request.body.userId.trim().toLowerCase(), request.body.password);
    reply.setCookie(sessionCookieOf(services.tenantId), session.token, { ...cookieOptions, expires: session.expiresAt });
    return { user: services.projects.sessionUser(session.user), tenant: await tenants.describe(services.tenantId), expiresAt: session.expiresAt.toISOString() };
  });

  /**
   * The first admin of a fresh installation (ADR 0030), public like the login: whether it is still
   * needed, and creating it with the setup code the server wrote out. Only for the default tenant;
   * other tenants get their first admin from an admin or the CLI.
   */
  api.get('/auth/first-admin', async () => tenants.default.auth.gatewayRequired
    ? { needed: false, gateway: true } : { needed: await tenants.default.firstAdmin.needed() });

  api.post<{ Body: FirstAdminBody }>('/auth/first-admin', { schema: { body: FIRST_ADMIN_BODY } }, async (request, reply) => {
    const services = tenants.default;
    if (services.auth.gatewayRequired) throw new AuthenticationError('Use the identity gateway');
    const session = await services.firstAdmin.create(request.body);
    reply.setCookie(sessionCookieOf(services.tenantId), session.token, { ...cookieOptions, expires: session.expiresAt });
    return reply.code(201).send({ user: services.projects.sessionUser(session.user), tenant: await tenants.describe(services.tenantId), expiresAt: session.expiresAt.toISOString() });
  });

  api.get('/auth/session', { onRequest: requireRole('auditor', 'self') }, async (request) => ({
    user: servicesOf(request).projects.sessionUser(humanOf(request).user),
    ...(servicesOf(request).auth.gatewayRequired ? { gateway: true } : {}),
    tenant: await tenants.describe(servicesOf(request).tenantId),
  }));

  /**
   * The tenants this browser is logged in to, with who is logged in there, for the console's tenant
   * switcher. Only the sessions the browser holds are looked at, so it reveals no other tenant.
   */
  api.get('/auth/tenants', async (request) => {
    const sessions: { tenant: { id: string; name: string }; user: User }[] = [];
    for (const [name, token] of Object.entries(request.cookies)) {
      const tenantId = token ? cookieTenant(name, token) : null;
      if (!token || !tenantId) continue;
      const services = await tenants.get(tenantId).catch((error: unknown) => {
        if (error instanceof NotFoundError) return null;
        throw error;
      });
      const user = services ? await services.auth.sessionUser(token) : null;
      if (user) sessions.push({ tenant: await tenants.describe(tenantId), user });
    }
    return sessions.sort((a, b) => a.tenant.id.localeCompare(b.tenant.id));
  });

  api.post('/auth/logout', { onRequest: requireRole('auditor', 'self') }, async (request, reply) => {
    const { user, sessionToken, services } = humanOf(request);
    await services.auth.logout(sessionToken, user);
    reply.clearCookie(sessionCookieOf(services.tenantId), cookieOptions);
    return { ok: true };
  });

  const self = { onRequest: requireRole('auditor', 'self') };
  const params = { type: 'object', required: ['channel'], properties: { channel: { enum: CHAT_CHANNELS } } };
  type LinkRequest = { Params: { channel: ChatChannel } };
  api.get('/auth/chat-links', self, async (request, reply) => {
    const { user, services, sessionToken } = humanOf(request);
    reply.header('cache-control', 'no-store');
    return services.chatApprovals.links(user, sessionToken);
  });
  api.post<LinkRequest>('/auth/chat-links/:channel/start', { ...self, schema: { params } }, async (request, reply) => {
    const { user, services, sessionToken } = humanOf(request);
    const challenge = await services.chatApprovals.startLink(user.id, sessionToken, request.params.channel);
    return reply.header('cache-control', 'no-store').code(201).send(challenge);
  });
  api.post<LinkRequest & { Body: IdParams }>('/auth/chat-links/:channel/confirm',
    { ...self, schema: { params, body: ID_PARAMS } }, async request => {
      const { user, services, sessionToken } = humanOf(request);
      return services.chatApprovals.confirmLink(user.id, sessionToken, request.params.channel, request.body.id);
    });
  api.delete<LinkRequest>('/auth/chat-links/:channel', { ...self, schema: { params } }, async request => {
    const { user, services } = humanOf(request);
    return services.chatApprovals.unlink(user.id, request.params.channel, actorOf(user));
  });

  api.post<{ Body: ContactBody }>(
    '/auth/contact',
    { schema: { body: CONTACT_BODY }, onRequest: requireRole('auditor', 'self') },
    async (request) => {
      const { user } = humanOf(request);
      return servicesOf(request).users.setContact(user.id, request.body, actorOf(user));
    },
  );

  api.post<{ Body: PasswordBody }>(
    '/auth/password',
    { schema: { body: PASSWORD_BODY }, onRequest: requireRole('auditor', 'self') },
    async (request) => {
      const { user, sessionToken } = humanOf(request);
      await servicesOf(request).auth.changePassword(user, sessionToken, request.body.currentPassword, request.body.newPassword);
      return { ok: true };
    },
  );
};
