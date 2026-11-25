import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, REASON_BODY, type IdParams, type ReasonBody } from './schemas.ts';

/** Undoing actions and rolling cases back (ADR 0017): everyone logged in sees what can be undone; approvers undo. */
export const undoRoutes: FastifyPluginAsync = async (api) => {
  const approver = requireRole('approver');

  api.get<{ Params: IdParams }>('/cases/:id/rollback', { onRequest: requireRole('auditor'), schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).undo.plan(request.params.id),
  );

  api.post<{ Params: IdParams; Body: ReasonBody }>(
    '/cases/:id/rollback',
    { onRequest: approver, schema: { params: ID_PARAMS, body: REASON_BODY } },
    async (request) => servicesOf(request).undo.rollback(request.params.id, request.body.reason, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: IdParams; Body: ReasonBody }>(
    '/actions/:id/undo',
    { onRequest: approver, schema: { params: ID_PARAMS, body: REASON_BODY } },
    async (request, reply) => reply.code(201).send(await servicesOf(request).undo.undo(request.params.id, request.body.reason, actorOf(humanOf(request).user))),
  );
};
