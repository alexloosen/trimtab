import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { SettingUpdate } from '../services/index.ts';
import { humanOf, requireRole, servicesOf } from './auth.ts';

const CONNECTOR_PARAMS = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[a-z0-9-]{1,50}$' } },
} as const;

const SETTINGS_BODY = {
  type: 'object',
  required: ['changes'],
  additionalProperties: false,
  properties: {
    changes: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      items: {
        type: 'object',
        required: ['key', 'value'],
        additionalProperties: false,
        properties: {
          key: { type: 'string', minLength: 1, maxLength: 120 },
          value: { type: ['string', 'null'], maxLength: 200_000 },
        },
      },
    },
  },
} as const;

/**
 * What the tenant is connected to and how it is set up: everyone logged in may look, since it is
 * what explains where an approved action goes. Only admins test connections, which reach out, and
 * change the configuration (ADR 0031), which they see without its secrets.
 */
export const setupRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };

  api.get('/setup', read, async (request) => {
    const { setup } = servicesOf(request);
    return { connectors: await setup.connectors(), areas: setup.areas() };
  });

  api.post<{ Params: { id: string } }>('/connectors/:id/check', { onRequest: requireRole('admin'), schema: { params: CONNECTOR_PARAMS } }, async (request) =>
    servicesOf(request).setup.check(request.params.id),
  );

  const admin = { onRequest: requireRole('admin') };
  api.get('/settings', admin, async (request) => servicesOf(request).settings.overview());

  api.put<{ Body: { changes: SettingUpdate[] } }>('/settings', { ...admin, schema: { body: SETTINGS_BODY } }, async (request) =>
    servicesOf(request).settings.update(request.body.changes, actorOf(humanOf(request).user)),
  );

  // Answers before the server goes down; the console waits for it to come back (ADR 0033).
  api.post('/server/restart', admin, async (request, reply) => {
    await servicesOf(request).settings.restart(actorOf(humanOf(request).user));
    return reply.code(202).send({ restarting: true });
  });
};
