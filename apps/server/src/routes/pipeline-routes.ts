import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { humanOf, requireRole } from './auth.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

/** The pipeline (ADR 0012): everyone logged in sees it and each case's stage; approvers pause and resume cases. */
export const pipelineRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const read = { onRequest: requireRole('auditor') };
  const approver = { onRequest: requireRole('approver') };

  api.get('/pipeline', read, async () => ({ enabled: services.pipeline.enabled, pipeline: services.pipeline.pipeline }));

  api.get<{ Params: IdParams }>('/cases/:id/pipeline', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    services.pipeline.ofCase(request.params.id),
  );

  api.post<{ Params: IdParams }>('/cases/:id/pipeline/pause', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    services.pipeline.pause(request.params.id, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: IdParams }>('/cases/:id/pipeline/resume', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    services.pipeline.resume(request.params.id, actorOf(humanOf(request).user)),
  );
};
