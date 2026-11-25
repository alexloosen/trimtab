import type { FastifyPluginAsync } from 'fastify';
import { assertMayOpenCase } from '../services/index.ts';
import { actorOfCaller, callerOf, requireAgentOrRole, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

interface OpenCaseBody {
  title: string;
  source?: string;
  externalRef?: string;
  url?: string;
}

const OPEN_CASE_BODY = {
  type: 'object',
  required: ['title'],
  additionalProperties: false,
  properties: {
    title: { type: 'string', minLength: 1, maxLength: 500 },
    source: { type: 'string', minLength: 1, maxLength: 200 },
    externalRef: { type: 'string', minLength: 1, maxLength: 300 },
    // Shown as a link in the console, so only web addresses.
    url: { type: 'string', pattern: '^https?://', maxLength: 2000 },
  },
} as const;

/**
 * Cases are opened by agents (e.g. intake on a new mail) or by approvers; everyone logged in can read
 * them. With an external reference, opening is idempotent: the case that has it comes back with 200.
 */
export const caseRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };

  api.get('/cases', read, async (request) => servicesOf(request).cases.list());

  api.post<{ Body: OpenCaseBody }>(
    '/cases',
    { onRequest: requireAgentOrRole('approver'), schema: { body: OPEN_CASE_BODY } },
    async (request, reply) => {
      const caller = callerOf(request);
      if (caller.kind === 'agent') assertMayOpenCase(caller.run);
      const opened = await servicesOf(request).cases.open({ ...request.body, openedBy: actorOfCaller(caller) });
      return reply.code(opened.created ? 201 : 200).send(opened.case);
    },
  );

  api.get<{ Params: IdParams }>('/cases/:id', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).cases.get(request.params.id),
  );

  api.get<{ Params: IdParams }>('/cases/:id/actions', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).cases.actionsOf(request.params.id),
  );

  api.get<{ Params: IdParams }>('/cases/:id/messages', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).messages.ofCase(request.params.id),
  );

  api.get<{ Params: IdParams }>('/cases/:id/pull-requests', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pullRequests.ofCase(request.params.id),
  );
};
