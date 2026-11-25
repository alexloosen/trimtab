import type { FastifyPluginAsync } from 'fastify';
import { requireRole, servicesOf } from './auth.ts';

/** What can be executed (the catalog) and what has been (the outbox). Read-only, auditors and above. */
export const executionRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };

  // With whether Trimtab can undo each type (ADR 0017), for the console to say so on every action.
  api.get('/catalog', read, async (request) =>
    servicesOf(request).actions.catalog.specs().map((spec) => ({ ...spec, undoable: servicesOf(request).actions.catalog.canUndo(spec.type) })),
  );

  api.get('/outbox', read, async (request) => servicesOf(request).execution.outbox());
};
