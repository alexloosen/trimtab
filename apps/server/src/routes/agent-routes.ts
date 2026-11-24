import { ACTOR_ID_PATTERN_SOURCE } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';

const AGENT_PARAMS = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE } },
} as const;

/**
 * Read-only for now. Registering, pausing and rotating tokens happen through the CLI until humans
 * authenticate (phase 1b, work package 3); then they move here, restricted to admins.
 */
export const agentRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  api.get('/agents', async () => services.agents.list());

  api.get<{ Params: { id: string } }>('/agents/:id', { schema: { params: AGENT_PARAMS } }, async (request) =>
    services.agents.get(request.params.id),
  );
};
