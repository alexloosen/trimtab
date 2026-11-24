import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

interface OpenCaseBody {
  title: string;
  source?: string;
}

const OPEN_CASE_BODY = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 500 },
    source: { type: 'string', minLength: 1, maxLength: 200 },
  },
} as const;

export const caseRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  api.get('/cases', async () => services.cases.list());

  api.post<{ Body: OpenCaseBody }>('/cases', { schema: { body: OPEN_CASE_BODY } }, async (request, reply) => {
    // Until there is authentication, the API itself is the actor.
    const created = await services.cases.open({ ...request.body, openedBy: { type: 'system', id: 'api' } });
    return reply.code(201).send(created);
  });

  api.get<{ Params: IdParams }>('/cases/:id', { schema: { params: ID_PARAMS } }, async (request) =>
    services.cases.get(request.params.id),
  );

  api.get<{ Params: IdParams }>('/cases/:id/actions', { schema: { params: ID_PARAMS } }, async (request) =>
    services.cases.actionsOf(request.params.id),
  );
};
