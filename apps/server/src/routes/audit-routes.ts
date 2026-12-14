import type { FastifyPluginAsync } from 'fastify';
import { callerOf, requireRole, servicesOf } from './auth.ts';
import { UUID } from './schemas.ts';

interface AuditQuerystring {
  afterSeq: number;
  beforeSeq?: number;
  order?: 'asc' | 'desc';
  limit: number;
  caseId?: string;
  eventType?: string;
  actorId?: string;
}

const AUDIT_QUERYSTRING = {
  type: 'object',
  additionalProperties: false,
  properties: {
    afterSeq: { type: 'integer', minimum: 0, default: 0 },
    beforeSeq: { type: 'integer', minimum: 1 },
    order: { enum: ['asc', 'desc'] },
    limit: { type: 'integer', minimum: 1, maximum: 1000, default: 100 },
    caseId: UUID,
    eventType: { type: 'string', minLength: 1, maxLength: 120 },
    actorId: { type: 'string', minLength: 1, maxLength: 120 },
  },
} as const;

/** Reading and verifying the audit log (auditors and above); anchoring on demand (admins). */
export const auditRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };

  api.get<{ Querystring: AuditQuerystring }>('/audit', { onRequest: requireRole('auditor', 'work'), schema: { querystring: AUDIT_QUERYSTRING } }, async request => {
    const caller = callerOf(request);
    const { caseId } = request.query;
    await caller.services.projects.authorize(caller, 'auditor', caseId ? 'case' : 'tenant', caseId);
    return caller.services.audit.read(request.query);
  });

  api.get('/audit/status', read, async (request) => servicesOf(request).audit.status());
  api.get('/audit/verify', read, async (request) => servicesOf(request).audit.verify());

  /** Anchors the newest entry now instead of waiting for the schedule; null if it already is. */
  api.post('/audit/anchor', { onRequest: requireRole('admin') }, async (request) => ({ anchor: await servicesOf(request).audit.anchorNow() }));
};
