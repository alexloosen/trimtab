import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

/** The pipeline (ADR 0012): everyone logged in sees it and each case's stage; approvers pause and resume cases. */
export const pipelineRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };
  const approver = { onRequest: requireRole('approver') };

  api.get('/pipeline', read, async (request) => ({ enabled: servicesOf(request).pipeline.enabled, pipeline: servicesOf(request).pipeline.pipeline }));

  api.get<{ Params: IdParams }>('/cases/:id/pipeline', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pipeline.ofCase(request.params.id),
  );

  api.post<{ Params: IdParams }>('/cases/:id/pipeline/pause', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pipeline.pause(request.params.id, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: IdParams }>('/cases/:id/pipeline/resume', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pipeline.resume(request.params.id, actorOf(humanOf(request).user)),
  );
};
