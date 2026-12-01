import { actorOf, ACTOR_ID_PATTERN_SOURCE, AGENT_RUNTIMES, type AgentRuntime } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';
import { REASON_BODY, type ReasonBody } from './schemas.ts';

const AGENT_PARAMS = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE } },
} as const;

interface RegisterAgentBody {
  id: string;
  description?: string;
  worksWith?: { runtime: AgentRuntime; model: string | null };
}

const REGISTER_AGENT_BODY = {
  type: 'object',
  required: ['id'],
  additionalProperties: false,
  properties: {
    id: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE },
    description: { type: 'string', maxLength: 500 },
    worksWith: {
      type: 'object',
      required: ['runtime', 'model'],
      additionalProperties: false,
      properties: { runtime: { enum: AGENT_RUNTIMES }, model: { type: ['string', 'null'], maxLength: 100 } },
    },
  },
} as const;

/** Everyone logged in can see agents; approvers pause and resume them; admins register them and rotate their tokens. */
export const agentRoutes: FastifyPluginAsync = async (api) => {
  const admin = requireRole('admin');

  api.get('/agents', { onRequest: requireRole('auditor') }, async (request) => servicesOf(request).agents.list());

  api.get<{ Params: { id: string } }>('/agents/:id', { onRequest: requireRole('auditor'), schema: { params: AGENT_PARAMS } }, async (request) =>
    servicesOf(request).agents.get(request.params.id),
  );

  /** How people decided on the agent's actions, per type, and where the trust ramp stands (ADR 0020). */
  api.get<{ Params: { id: string } }>('/agents/:id/track-record', { onRequest: requireRole('auditor'), schema: { params: AGENT_PARAMS } }, async (request) =>
    servicesOf(request).trustRamp.trackRecords(request.params.id),
  );

  api.post<{ Body: RegisterAgentBody }>('/agents', { onRequest: admin, schema: { body: REGISTER_AGENT_BODY } }, async (request, reply) => {
    const { id, description, worksWith } = request.body;
    const created = await servicesOf(request).agents.register(id, description ?? '', actorOf(humanOf(request).user), worksWith);
    return reply.code(201).send(created);
  });

  const params = { onRequest: admin, schema: { params: AGENT_PARAMS } };

  // A kill switch (ADR 0014): approvers can pull it, since they are the ones watching the queue.
  const approver = requireRole('approver');

  api.post<{ Params: { id: string }; Body: ReasonBody }>(
    '/agents/:id/pause',
    { onRequest: approver, schema: { params: AGENT_PARAMS, body: REASON_BODY } },
    async (request) => servicesOf(request).switches.pauseAgent(request.params.id, request.body.reason, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: { id: string } }>('/agents/:id/resume', { onRequest: approver, schema: { params: AGENT_PARAMS } }, async (request) =>
    servicesOf(request).switches.resumeAgent(request.params.id, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: { id: string } }>('/agents/:id/rotate', params, async (request) =>
    servicesOf(request).agents.rotateToken(request.params.id, actorOf(humanOf(request).user)),
  );
};
