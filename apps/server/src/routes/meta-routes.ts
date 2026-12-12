import { actorOf, undoneTypeOf, ValidationError, type JsonObject, type PolicyActionTypeInfo, type PolicyCatalogView, type PolicyRollbackResult } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf } from './auth.ts';
import { UUID } from './schemas.ts';

const SEQ_PARAMS = {
  type: 'object',
  required: ['seq'],
  properties: { seq: { type: 'integer', minimum: 1 } },
} as const;

interface PolicyChangeBody {
  replaces?: number;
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
    replaces: { type: 'integer', minimum: 1 },
  },
} as const;

const POLICY_VALIDATE_BODY = {
  type: 'object',
  required: ['source'],
  additionalProperties: false,
  properties: {
    source: { type: 'string', minLength: 1, maxLength: 200_000 },
  },
} as const;

const POLICY_SIMULATE_BODY = {
  type: 'object',
  required: ['source'],
  additionalProperties: false,
  properties: {
    source: { type: 'string', minLength: 1, maxLength: 200_000 },
    limit: { type: 'integer', minimum: 1, maximum: 500 },
  },
} as const;

const SHADOW_REPORT_QUERY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    limit: { type: 'integer', minimum: 1, maximum: 200 },
  },
} as const;

interface PolicyActivateBody {
  source: string;
  replaces: number | null;
  reason: string;
}

const POLICY_ACTIVATE_BODY = {
  type: 'object',
  required: ['source', 'replaces', 'reason'],
  additionalProperties: false,
  properties: {
    source: { type: 'string', minLength: 1, maxLength: 200_000 },
    replaces: { type: ['integer', 'null'], minimum: 1 },
    reason: { type: 'string', minLength: 1, maxLength: 2000 },
  },
} as const;

interface PolicyRollbackBody {
  replaces?: number;
  reason?: string;
  mode?: 'direct' | 'propose';
}

const POLICY_ROLLBACK_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    reason: { type: 'string', maxLength: 2000 },
    replaces: { type: 'integer', minimum: 1 },
    mode: { enum: ['direct', 'propose'] },
  },
} as const;

function targetFieldsOf(target: unknown): string[] {
  if (typeof target !== 'object' || target === null || Array.isArray(target)) return [];
  const props = (target as { properties?: unknown }).properties;
  if (typeof props !== 'object' || props === null || Array.isArray(props)) return [];
  return Object.keys(props);
}

/** Health check (public), the active policy, its versions (ADR 0018) and changes to it (ADR 0019). */
export const metaRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };
  const admin = { onRequest: requireRole('admin') };

  api.get('/health', async () => ({ ok: true }));

  api.get('/ready', read, async (request, reply) => {
    const status = await servicesOf(request).readiness();
    return reply.code(status.ready ? 200 : 503).send(status);
  });

  api.get('/cockpit', read, async (request) => {
    const services = servicesOf(request);
    const budget = services.pipeline.pipeline?.maxUsdPerDay ?? null;
    return services.cases.cockpit(budget);
  });

  api.get('/policy', read, async (request) => servicesOf(request).policy.current());

  api.get('/policy/catalog', read, async (request): Promise<PolicyCatalogView> => {
    const services = servicesOf(request);
    const { catalog } = services.actions;
    const actionTypes: PolicyActionTypeInfo[] = catalog.specs().map((spec) => ({
      type: spec.type,
      description: spec.description,
      readOnly: spec.readOnly === true,
      isUndo: undoneTypeOf(spec.type) !== null,
      connectorId: catalog.connectorFor(spec.type).id,
      targetFields: targetFieldsOf(spec.target),
      targetSchema: spec.target,
      reversible: services.actions.reversible(spec.type),
    }));
    const governance = await services.policyVersions.governanceStatus();
    return {
      actionTypes,
      managedRoleIds: services.runs.roles().map((role) => role.id),
      ...governance,
    };
  });

  api.post<{ Body: { agentId: string; type: string; target: JsonObject } }>(
    '/policy/check',
    {
      ...read,
      schema: {
        body: {
          type: 'object', additionalProperties: false, required: ['agentId', 'type', 'target'],
          properties: {
            agentId: { type: 'string', minLength: 1, maxLength: 128 },
            type: { type: 'string', minLength: 1, maxLength: 256 },
            target: { type: 'object' },
          },
        },
      },
    },
    async request => servicesOf(request).actions.checkPermission(request.body),
  );

  api.post<{ Body: { source: string } }>('/policy/validate', { ...admin, schema: { body: POLICY_VALIDATE_BODY } }, async (request) => {
    const services = servicesOf(request);
    const managedRoleIds = services.runs.roles().map((role) => role.id);
    return services.policyVersions.validate(request.body.source, managedRoleIds);
  });

  /** Dry-run replay simulator against recent historical actions (Phase 9.3, read-only). */
  api.post<{ Body: { source: string; limit?: number } }>(
    '/policy/simulate',
    { ...admin, schema: { body: POLICY_SIMULATE_BODY } },
    async (request) => {
      const services = servicesOf(request);
      const activePolicy = await services.policy.current();
      return services.policyVersions.simulate({
        source: request.body.source,
        activePolicy,
        actions: services.actions,
        limit: request.body.limit,
      });
    },
  );

  /** Shadow Mode onboarding impact report computed from audited shadowed evaluations (Phase 9.3). */
  api.get<{ Querystring: { limit?: number } }>(
    '/policy/shadow-report',
    { ...read, schema: { querystring: SHADOW_REPORT_QUERY } },
    async (request) => servicesOf(request).policyVersions.shadowReport(request.query.limit),
  );

  /** Every version ever activated, the active one first; without their sources. */
  api.get('/policy/versions', read, async (request) => servicesOf(request).policyVersions.history());

  api.get<{ Params: { seq: number } }>('/policy/versions/:seq', { ...read, schema: { params: SEQ_PARAMS } }, async (request) =>
    servicesOf(request).policyVersions.get(request.params.seq),
  );

  /** Direct activation for solo-admin tenants or explicit setup/dev opt-in. */
  api.post<{ Body: PolicyActivateBody }>('/policy/activate', { ...admin, schema: { body: POLICY_ACTIVATE_BODY } }, async (request, reply) =>
    reply.code(201).send(await servicesOf(request).policyVersions.activateDirect({ ...request.body, by: actorOf(humanOf(request).user) })),
  );

  /** Admins propose; the policy rates it T3, and a second person approves it in the inbox. */
  api.post<{ Body: PolicyChangeBody }>('/policy/changes', { ...admin, schema: { body: POLICY_CHANGE_BODY } }, async (request, reply) =>
    reply.code(201).send(await servicesOf(request).policyChanges.propose({ ...request.body, by: actorOf(humanOf(request).user) })),
  );

  /** Restore a historical policy version directly (solo-admin) or as a T3 proposal (multi-admin). */
  api.post<{ Params: { seq: number }; Body: PolicyRollbackBody }>(
    '/policy/versions/:seq/rollback',
    {
      ...admin,
      schema: { params: SEQ_PARAMS, body: POLICY_ROLLBACK_BODY },
      preValidation: async (request) => {
        request.body ??= {};
      },
    },
    async (request, reply): Promise<PolicyRollbackResult> => {
      const services = servicesOf(request);
      const by = actorOf(humanOf(request).user);
      const historical = await services.policyVersions.get(request.params.seq);
      const reason = request.body.reason?.trim() || `Rollback to version ${historical.seq}`;
      const governance = await services.policyVersions.governanceStatus();
      const mode = request.body.mode ?? (governance.directActivationAllowed ? 'direct' : 'propose');
      if (mode === 'direct') {
        const active = await services.policyVersions.active();
        if (!active) throw new ValidationError('No policy is active yet, so there is nothing to roll back');
        const version = await services.policyVersions.activateDirect({
          source: historical.source,
          replaces: request.body.replaces ?? active.seq,
          reason,
          by,
        });
        return reply.code(201).send({ mode: 'activated', version });
      }
      const action = await services.policyChanges.propose({
        source: historical.source,
        summary: reason,
        replaces: request.body.replaces,
        by,
      });
      return reply.code(201).send({ mode: 'proposed', action });
    },
  );
};
