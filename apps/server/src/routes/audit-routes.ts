import type { FastifyPluginAsync } from 'fastify';
import { requireRole, servicesOf } from './auth.ts';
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

/** Reading and verifying the audit log (auditors and above); anchoring on demand (admins). */
export const auditRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };

  api.get<{ Querystring: AuditQuerystring }>('/audit', { ...read, schema: { querystring: AUDIT_QUERYSTRING } }, async (request) =>
    servicesOf(request).audit.read(request.query),
  );

  api.get('/audit/verify', read, async (request) => servicesOf(request).audit.verify());

  /** Anchors the newest entry now instead of waiting for the schedule; null if it already is. */
  api.post('/audit/anchor', { onRequest: requireRole('admin') }, async (request) => ({ anchor: await servicesOf(request).audit.anchorNow() }));
};
