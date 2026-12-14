import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { PIPELINE_EVENTS } from '@trimtab/pipeline';
import { humanOf, requireRole, servicesOf } from './auth.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

/** The pipeline (ADR 0012): everyone logged in sees it and each case's stage; approvers pause and resume cases. */
export const pipelineRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };
  const approver = { onRequest: requireRole('approver', 'case') };

  api.get('/pipeline/catalog', read, async () => PIPELINE_EVENTS);
  api.post<{ Body: { name: string; attributes: Record<string, string | boolean>; repo?: string } }>(
    '/pipeline/preview',
    { ...read, schema: { body: {
      type: 'object', additionalProperties: false, required: ['name', 'attributes'],
      properties: {
        name: { type: 'string', maxLength: 100 }, repo: { type: 'string', maxLength: 200 },
        attributes: { type: 'object', maxProperties: 16 },
      },
    } } },
    async request => servicesOf(request).pipeline.preview(request.body.name, request.body.attributes, request.body.repo),
  );

  api.get('/pipeline', read, async (request) => ({ enabled: servicesOf(request).pipeline.enabled, pipeline: servicesOf(request).pipeline.pipeline }));

  api.get<{ Params: IdParams }>('/cases/:id/pipeline', { onRequest: requireRole('auditor', 'case'), schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pipeline.ofCase(request.params.id),
  );

  api.post<{ Params: IdParams }>('/cases/:id/pipeline/pause', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pipeline.pause(request.params.id, actorOf(humanOf(request).user)),
  );

  api.post<{ Params: IdParams }>('/cases/:id/pipeline/resume', { ...approver, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).pipeline.resume(request.params.id, actorOf(humanOf(request).user)),
  );
};
