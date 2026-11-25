import { actorOf, ACTOR_ID_PATTERN_SOURCE } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { humanOf, requireRole } from './auth.ts';
import { REASON_BODY, type ReasonBody } from './schemas.ts';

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

/** Everyone logged in can see agents; approvers pause and resume them; admins register them and rotate their tokens. */
export const agentRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const admin = requireRole('admin');

  api.get('/agents', { onRequest: requireRole('auditor') }, async () => services.agents.list());

  api.get<{ Params: { id: string } }>('/agents/:id', { onRequest: requireRole('auditor'), schema: { params: AGENT_PARAMS } }, async (request) =>
    services.agents.get(request.params.id),
  );

  /** How people decided on the agent's actions, per type, and where the trust ramp stands (ADR 0020). */
  api.get<{ Params: { id: string } }>('/agents/:id/track-record', { onRequest: requireRole('auditor'), schema: { params: AGENT_PARAMS } }, async (request) =>
    services.trustRamp.trackRecords(request.params.id),
  );

  api.post<{ Body: RegisterAgentBody }>('/agents', { onRequest: admin, schema: { body: REGISTER_AGENT_BODY } }, async (request, reply) => {
    const created = await services.agents.register(request.body.id, request.body.description ?? '', actorOf(humanOf(request).user));
    return reply.code(201).send(created);
  });

  const params = { onRequest: admin, schema: { params: AGENT_PARAMS } };

  // A kill switch (ADR 0014): approvers can pull it, since they are the ones watching the queue.
  const approver = requireRole('approver');

  api.post<{ Params: { id: string }; Body: ReasonBody }>(
    '/agents/:id/pause',
    { onRequest: approver, schema: { params: AGENT_PARAMS, body: REASON_BODY } },
    async (request) => services.switches.pauseAgent(request.params.id, request.body.reason, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: { id: string } }>('/agents/:id/resume', { onRequest: approver, schema: { params: AGENT_PARAMS } }, async (request) =>
    services.switches.resumeAgent(request.params.id, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: { id: string } }>('/agents/:id/rotate', params, async (request) =>
    services.agents.rotateToken(request.params.id, actorOf(humanOf(request).user)),
  );
};
