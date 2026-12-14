import { actorOf, ACTOR_ID_PATTERN_SOURCE, CHAT_CHANNELS, ROLES, type Role, type ChatChannel, type UserStatus } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';

const USER_PARAMS = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE } },
} as const;

interface CreateUserBody {
  id: string;
  displayName: string;
  role: Role;
}

const CREATE_USER_BODY = {
  type: 'object',
  required: ['id', 'displayName', 'role'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE },
    displayName: { type: 'string', minLength: 1, maxLength: 200 },
    role: { type: 'string', enum: [...ROLES] },
  },
} as const;

interface UpdateUserBody {
  role?: Role;
  status?: UserStatus;
}

const UPDATE_USER_BODY = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  maxProperties: 1,
  properties: {
    role: { type: 'string', enum: [...ROLES] },
    status: { type: 'string', enum: ['active', 'disabled'] },
  },
} as const;

/** User management, for admins only. Only installations with local sign-in issue passwords. */
export const userRoutes: FastifyPluginAsync = async (api) => {
  const admin = { onRequest: requireRole('admin') };

  api.get('/users', admin, async (request) => servicesOf(request).users.list());

  api.delete<{ Params: { id: string; channel: ChatChannel } }>('/users/:id/chat-links/:channel', {
    ...admin, schema: { params: { ...USER_PARAMS, required: ['id', 'channel'],
      properties: { ...USER_PARAMS.properties, channel: { enum: CHAT_CHANNELS } } } },
  }, async request => servicesOf(request).chatApprovals.unlink(request.params.id, request.params.channel, actorOf(humanOf(request).user)));

  api.post<{ Body: CreateUserBody }>('/users', { ...admin, schema: { body: CREATE_USER_BODY } }, async (request, reply) => {
    const { id, displayName, role } = request.body;
    const { users, auth } = servicesOf(request);
    const created = await users.create(id, displayName, role, actorOf(humanOf(request).user));
    return reply.header('cache-control', 'no-store').code(201).send(auth.gatewayRequired ? { user: created.user } : created);
  });

  api.patch<{ Params: { id: string }; Body: UpdateUserBody }>(
    '/users/:id',
    { ...admin, schema: { params: USER_PARAMS, body: UPDATE_USER_BODY } },
    async (request) => {
      const by = actorOf(humanOf(request).user);
      const { id } = request.params;
      const { role, status } = request.body;
      if (role) return servicesOf(request).users.changeRole(id, role, by);
      return status === 'disabled' ? servicesOf(request).users.disable(id, by) : servicesOf(request).users.enable(id, by);
    },
  );

  api.post<{ Params: { id: string } }>('/users/:id/reset-password', { ...admin, schema: { params: USER_PARAMS } }, async (request, reply) => {
    const { users, auth } = servicesOf(request);
    auth.assertLocalPasswordChange();
    reply.header('cache-control', 'no-store');
    return users.resetPassword(request.params.id, actorOf(humanOf(request).user));
  });

  api.post<{ Params: { id: string }; Body: ContactBody }>(
    '/users/:id/contact',
    { ...admin, schema: { params: USER_PARAMS, body: CONTACT_BODY } },
    async (request) => servicesOf(request).users.setContact(request.params.id, request.body, actorOf(humanOf(request).user)),
  );
};

export interface ContactBody {
  email: string | null;
  notifyByEmail: boolean;
  slackUserId?: string | null;
  teamsUserId?: string | null;
}

export const CONTACT_BODY = {
  type: 'object',
  required: ['email', 'notifyByEmail'],
  additionalProperties: false,
  properties: {
    email: { type: ['string', 'null'], maxLength: 320 },
    notifyByEmail: { type: 'boolean' },
    slackUserId: { type: ['string', 'null'], maxLength: 64 },
    teamsUserId: { type: ['string', 'null'], maxLength: 200 },
  },
} as const;
