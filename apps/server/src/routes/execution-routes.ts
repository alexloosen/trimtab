import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { requireRole } from './auth.ts';

/** What can be executed (the catalog) and what has been (the outbox). Read-only, auditors and above. */
export const executionRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const read = { onRequest: requireRole('auditor') };

  // With whether Trimtab can undo each type (ADR 0017), for the console to say so on every action.
  api.get('/catalog', read, async () =>
    services.actions.catalog.specs().map((spec) => ({ ...spec, undoable: services.actions.catalog.canUndo(spec.type) })),
  );

  api.get('/outbox', read, async () => services.execution.outbox());
};
