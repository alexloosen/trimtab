import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { requireRole } from './auth.ts';

/** Health check (public) and the active policy. */
export const metaRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  api.get('/health', async () => ({ ok: true }));

  api.get('/policy', { onRequest: requireRole('auditor') }, async () => services.actions.policy);
};
