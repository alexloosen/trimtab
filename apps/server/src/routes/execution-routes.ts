import type { FastifyPluginAsync } from 'fastify';
import { requireRole, servicesOf } from './auth.ts';

/** What can be executed (the catalog) and what has been (the outbox). Read-only, auditors and above. */
export const executionRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };

  // With whether and how Trimtab can undo each type (ADRs 0017, 0027), for the console to say so on every action.
  api.get('/catalog', { onRequest: requireRole('auditor', 'work') }, async (request) => {
    const { actions: { catalog }, execution, projects } = servicesOf(request);
    return catalog.specs().filter(spec => projects.allowsActionType(spec.type)).map((spec) => {
      const method = catalog.undoMethod(spec.type);
      return { ...spec, connectorId: catalog.connectorFor(spec.type).id, mode: execution.modeFor(spec.type),
        readOnly: spec.readOnly === true, undoable: catalog.canUndo(spec.type), undo: method && { how: method.how, restores: method.restores } };
    });
  });

  api.get('/execution/holds', read, async request => servicesOf(request).execution.heldTypes());

  api.get('/outbox', read, async (request) => servicesOf(request).execution.outbox());
};
