import { actorOf, ACTOR_ID_PATTERN_SOURCE } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { humanOf, requireRole } from './auth.ts';

const AGENT_PARAMS = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE } },
} as const;

interface RegisterAgentBody {
  id: string;
  description?: string;
}

const REGISTER_AGENT_BODY = {
  type: 'object',
  required: ['id'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE },
    description: { type: 'string', maxLength: 500 },
  },
} as const;

/** Everyone logged in can see agents; only admins register them, pause them and rotate their tokens. */
export const agentRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const admin = requireRole('admin');

  api.get('/agents', { onRequest: requireRole('auditor') }, async () => services.agents.list());

  api.get<{ Params: { id: string } }>('/agents/:id', { onRequest: requireRole('auditor'), schema: { params: AGENT_PARAMS } }, async (request) =>
    services.agents.get(request.params.id),
  );

  api.post<{ Body: RegisterAgentBody }>('/agents', { onRequest: admin, schema: { body: REGISTER_AGENT_BODY } }, async (request, reply) => {
    const created = await services.agents.register(request.body.id, request.body.description ?? '', actorOf(humanOf(request).user));
    return reply.code(201).send(created);
  });

  const params = { onRequest: admin, schema: { params: AGENT_PARAMS } };

  api.post<{ Params: { id: string } }>('/agents/:id/pause', params, async (request) =>
    services.agents.pause(request.params.id, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: { id: string } }>('/agents/:id/resume', params, async (request) =>
    services.agents.resume(request.params.id, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: { id: string } }>('/agents/:id/rotate', params, async (request) =>
    services.agents.rotateToken(request.params.id, actorOf(humanOf(request).user)),
  );
};
