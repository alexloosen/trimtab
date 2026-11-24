import { actorOf, AGENT_ID_PATTERN_SOURCE } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { humanOf, requireRole } from './auth.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

interface StartRunBody {
  agentId: string;
  task: string;
  repo?: string;
}

const START_RUN_BODY = {
  type: 'object',
  required: ['agentId', 'task'],
  additionalProperties: false,
  properties: {
    agentId: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE },
    task: { type: 'string', minLength: 1, maxLength: 20000 },
    repo: { type: 'string', minLength: 1, maxLength: 200 },
  },
} as const;

/** Agent runs (ADR 0010): approvers start and cancel them; everyone logged in sees them. */
export const runRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const read = { onRequest: requireRole('auditor') };
  const approver = { onRequest: requireRole('approver') };

  // The roles without their instructions: those are in the repository.
  api.get('/runner', read, async () => ({
    enabled: services.runs.enabled,
    roles: services.runs.roles().map(({ id, description, workspace, tools, allow, model }) => ({ id, description, workspace, tools, allow, model })),
  }));

  api.get<{ Params: IdParams }>('/cases/:id/runs', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    services.runs.ofCase(request.params.id),
  );

  api.post<{ Params: IdParams; Body: StartRunBody }>(
    '/cases/:id/runs',
    { ...approver, schema: { params: ID_PARAMS, body: START_RUN_BODY } },
    async (request, reply) => {
      const run = await services.runs.start({ ...request.body, caseId: request.params.id, by: actorOf(humanOf(request).user) });
      return reply.code(201).send(run);
    },
  );

  api.get<{ Params: IdParams }>('/runs/:id', { ...read, schema: { params: ID_PARAMS } }, async (request) => services.runs.get(request.params.id));

  api.post<{ Params: IdParams }>('/runs/:id/cancel', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    services.runs.cancel(request.params.id, actorOf(humanOf(request).user)),
  );
};
