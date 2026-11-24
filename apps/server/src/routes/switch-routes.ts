import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { humanOf, requireRole } from './auth.ts';
import { REASON_BODY, type ReasonBody } from './schemas.ts';

/**
 * The global kill switches (ADR 0014). Everyone logged in sees them; approvers pause the pipeline;
 * only admins halt everything. Pausing one agent is under /agents.
 */
export const switchRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const by = (request: Parameters<typeof humanOf>[0]) => actorOf(humanOf(request).user);

  api.get('/switches', { onRequest: requireRole('auditor') }, async () => services.switches.state());

  api.post<{ Body: ReasonBody }>('/switches/halt', { onRequest: requireRole('admin'), schema: { body: REASON_BODY } }, async (request) =>
    services.switches.halt(request.body.reason, by(request)),
  );

  api.post('/switches/halt/release', { onRequest: requireRole('admin') }, async (request) => services.switches.resume(by(request)));

  api.post<{ Body: ReasonBody }>('/switches/pipeline', { onRequest: requireRole('approver'), schema: { body: REASON_BODY } }, async (request) =>
    services.switches.pausePipeline(request.body.reason, by(request)),
  );

  api.post('/switches/pipeline/release', { onRequest: requireRole('approver') }, async (request) => services.switches.resumePipeline(by(request)));
};
