import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { requireRole } from './auth.ts';

/** What can be executed (the catalog) and what has been (the outbox). Read-only, auditors and above. */
export const executionRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const read = { onRequest: requireRole('auditor') };

  api.get('/catalog', read, async () => services.actions.catalog.specs());

  api.get('/outbox', read, async () => services.execution.outbox());
};
