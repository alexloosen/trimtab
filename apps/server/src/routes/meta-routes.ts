import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { humanOf, requireRole } from './auth.ts';
import { UUID } from './schemas.ts';

const SEQ_PARAMS = {
  type: 'object',
  required: ['seq'],
  properties: { seq: { type: 'integer', minimum: 1 } },
} as const;

interface PolicyChangeBody {
  source: string;
  summary: string;
  caseId?: string;
}

const POLICY_CHANGE_BODY = {
  type: 'object',
  required: ['source', 'summary'],
  additionalProperties: false,
  properties: {
    source: { type: 'string', minLength: 1, maxLength: 200_000 },
    summary: { type: 'string', minLength: 1, maxLength: 2000 },
    caseId: UUID,
  },
} as const;

/** Health check (public), the active policy, its versions (ADR 0018) and changes to it (ADR 0019). */
export const metaRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const read = { onRequest: requireRole('auditor') };

  api.get('/health', async () => ({ ok: true }));

  api.get('/policy', read, async () => services.policy.current());

  /** Every version ever activated, the active one first; without their sources. */
  api.get('/policy/versions', read, async () => services.policyVersions.history());

  api.get<{ Params: { seq: number } }>('/policy/versions/:seq', { ...read, schema: { params: SEQ_PARAMS } }, async (request) =>
    services.policyVersions.get(request.params.seq),
  );

  /** Admins propose; the policy rates it T3, and a second person approves it in the inbox. */
  api.post<{ Body: PolicyChangeBody }>('/policy/changes', { onRequest: requireRole('admin'), schema: { body: POLICY_CHANGE_BODY } }, async (request, reply) =>
    reply.code(201).send(await services.policyChanges.propose({ ...request.body, by: actorOf(humanOf(request).user) })),
  );
};
