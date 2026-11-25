import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { requireRole } from './auth.ts';

const SEQ_PARAMS = {
  type: 'object',
  required: ['seq'],
  properties: { seq: { type: 'integer', minimum: 1 } },
} as const;

/** Health check (public), the active policy and its versions (ADR 0018). */
export const metaRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const read = { onRequest: requireRole('auditor') };

  api.get('/health', async () => ({ ok: true }));

  api.get('/policy', read, async () => services.policy.current());

  /** Every version ever activated, the active one first; without their sources. */
  api.get('/policy/versions', read, async () => services.policyVersions.history());

  api.get<{ Params: { seq: number } }>('/policy/versions/:seq', { ...read, schema: { params: SEQ_PARAMS } }, async (request) =>
    services.policyVersions.get(request.params.seq),
  );
};
