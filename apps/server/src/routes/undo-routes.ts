import { actorOf, type JsonObject } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

const REASON = { type: 'string', minLength: 1, maxLength: 500 } as const;
/** What a person adds to an undo; the catalog checks it against the undo type's payload. */
const UNDO_PAYLOAD = { type: 'object', maxProperties: 10 } as const;

interface UndoBody {
  reason: string;
  payload?: JsonObject;
}

interface RollbackBody extends UndoBody {
  /** Roll back to before this action; the whole case if absent. */
  from?: string;
}

const UNDO_BODY = { type: 'object', required: ['reason'], additionalProperties: false, properties: { reason: REASON, payload: UNDO_PAYLOAD } } as const;

const ROLLBACK_BODY = {
  type: 'object',
  required: ['reason'],
  additionalProperties: false,
  properties: { reason: REASON, payload: UNDO_PAYLOAD, from: ID_PARAMS.properties.id },
} as const;

/** Undoing actions and rolling cases back (ADRs 0017, 0027): everyone logged in sees what can be undone; approvers undo. */
export const undoRoutes: FastifyPluginAsync = async (api) => {
  const approver = requireRole('approver');

  api.get<{ Params: IdParams }>('/cases/:id/rollback', { onRequest: requireRole('auditor', 'case'), schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).undo.plan(request.params.id),
  );

  api.post<{ Params: IdParams; Body: RollbackBody }>(
    '/cases/:id/rollback',
    { onRequest: approver, schema: { params: ID_PARAMS, body: ROLLBACK_BODY } },
    async (request) => {
      const { reason, from, payload } = request.body;
      return servicesOf(request).undo.rollback(request.params.id, reason, actorOf(humanOf(request).user), {
        ...(from === undefined ? {} : { from }),
        ...(payload === undefined ? {} : { payload }),
      });
    },
  );

  api.post<{ Params: IdParams; Body: UndoBody }>(
    '/actions/:id/undo',
    { onRequest: approver, schema: { params: ID_PARAMS, body: UNDO_BODY } },
    async (request, reply) => {
      const { reason, payload } = request.body;
      return reply.code(201).send(await servicesOf(request).undo.undo(request.params.id, reason, actorOf(humanOf(request).user), payload));
    },
  );
};
