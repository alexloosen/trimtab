import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';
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
export const metaRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };

  api.get('/health', async () => ({ ok: true }));

  api.get('/policy', read, async (request) => servicesOf(request).policy.current());

  /** Every version ever activated, the active one first; without their sources. */
  api.get('/policy/versions', read, async (request) => servicesOf(request).policyVersions.history());

  api.get<{ Params: { seq: number } }>('/policy/versions/:seq', { ...read, schema: { params: SEQ_PARAMS } }, async (request) =>
    servicesOf(request).policyVersions.get(request.params.seq),
  );

  /** Admins propose; the policy rates it T3, and a second person approves it in the inbox. */
  api.post<{ Body: PolicyChangeBody }>('/policy/changes', { onRequest: requireRole('admin'), schema: { body: POLICY_CHANGE_BODY } }, async (request, reply) =>
    reply.code(201).send(await servicesOf(request).policyChanges.propose({ ...request.body, by: actorOf(humanOf(request).user) })),
  );
};
