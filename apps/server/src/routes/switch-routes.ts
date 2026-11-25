import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';
import { REASON_BODY, type ReasonBody } from './schemas.ts';

/**
 * The global kill switches (ADR 0014). Everyone logged in sees them; approvers pause the pipeline;
 * only admins halt everything. Pausing one agent is under /agents.
 */
export const switchRoutes: FastifyPluginAsync = async (api) => {
  const by = (request: Parameters<typeof humanOf>[0]) => actorOf(humanOf(request).user);

  api.get('/switches', { onRequest: requireRole('auditor') }, async (request) => servicesOf(request).switches.state());

  api.post<{ Body: ReasonBody }>('/switches/halt', { onRequest: requireRole('admin'), schema: { body: REASON_BODY } }, async (request) =>
    servicesOf(request).switches.halt(request.body.reason, by(request)),
  );

  api.post('/switches/halt/release', { onRequest: requireRole('admin') }, async (request) => servicesOf(request).switches.resume(by(request)));

  api.post<{ Body: ReasonBody }>('/switches/pipeline', { onRequest: requireRole('approver'), schema: { body: REASON_BODY } }, async (request) =>
    servicesOf(request).switches.pausePipeline(request.body.reason, by(request)),
  );

  api.post('/switches/pipeline/release', { onRequest: requireRole('approver') }, async (request) => servicesOf(request).switches.resumePipeline(by(request)));
};
