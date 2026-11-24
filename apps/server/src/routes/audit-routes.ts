import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { UUID } from './schemas.ts';

interface AuditQuerystring {
  afterSeq: number;
  limit: number;
  caseId?: string;
}

const AUDIT_QUERYSTRING = {
  type: 'object',
  additionalProperties: false,
  properties: {
    afterSeq: { type: 'integer', minimum: 0, default: 0 },
    limit: { type: 'integer', minimum: 1, maximum: 1000, default: 100 },
    caseId: UUID,
  },
} as const;

export const auditRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  api.get<{ Querystring: AuditQuerystring }>('/audit', { schema: { querystring: AUDIT_QUERYSTRING } }, async (request) =>
    services.audit.read(request.query),
  );

  api.get('/audit/verify', async () => services.audit.verify());
};
