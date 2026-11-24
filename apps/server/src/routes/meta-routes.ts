import type { Actor } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';

export interface MetaRoutesOptions {
  services: Services;
  operator: Actor | null;
}

/** Health check, the active policy and who decides in this instance. */
export const metaRoutes: FastifyPluginAsync<MetaRoutesOptions> = async (api, { services, operator }) => {
  api.get('/health', async () => ({ ok: true }));

  api.get('/me', async () => ({ operator }));

  api.get('/policy', async () => services.actions.policy);
};
