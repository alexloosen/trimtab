import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';

interface PublishBody {
  name: string;
  repo?: string | null;
  description?: string;
  content: string;
}

const PUBLISH_BODY = {
  type: 'object',
  required: ['name', 'content'],
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 100 },
    repo: { type: ['string', 'null'], maxLength: 200 },
    description: { type: 'string', maxLength: 500 },
    content: { type: 'string', minLength: 1, maxLength: 200_000 },
  },
} as const;

const NAME_PARAMS = {
  type: 'object',
  required: ['name'],
  properties: { name: { type: 'string', minLength: 1, maxLength: 100 } },
} as const;

/** Shared project context packs (Phase 8.4): auditors inspect, admins publish new versions or archive. */
export const contextPackRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };
  const admin = { onRequest: requireRole('admin') };

  api.get<{ Querystring: { all?: string } }>('/context-packs', read, async (request) => {
    const all = request.query.all === 'true' || request.query.all === '1';
    return servicesOf(request).contextPacks.list({ activeOnly: !all });
  });

  api.post<{ Body: PublishBody }>('/context-packs', { ...admin, schema: { body: PUBLISH_BODY } }, async (request, reply) => {
    const published = await servicesOf(request).contextPacks.publish({
      ...request.body,
      by: actorOf(humanOf(request).user),
    });
    return reply.code(201).send(published);
  });

  api.delete<{ Params: { name: string } }>('/context-packs/:name', { ...admin, schema: { params: NAME_PARAMS } }, async (request) =>
    servicesOf(request).contextPacks.archive(request.params.name, actorOf(humanOf(request).user)),
  );
};
