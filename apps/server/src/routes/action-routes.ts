import { ACTION_STATUSES, ACTION_TYPE_PATTERN_SOURCE, actorOf, type ActionStatus, type JsonObject } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { agentCallerOf, humanOf, requireAgent, requireRole, servicesOf, visibleRepositories } from './auth.ts';
import { ID_PARAMS, UUID, type IdParams } from './schemas.ts';

/** The proposing agent is not part of the body: it is whoever the bearer token belongs to. */
interface ProposeActionBody {
  caseId: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  reason: string;
  compensation?: JsonObject | null;
  callbackUrl?: string;
  externalRunId?: string;
  proposalKey?: string;
}

const PROPOSE_ACTION_BODY = {
  type: 'object',
  required: ['caseId', 'type', 'target', 'payload', 'reason'],
  additionalProperties: false,
  properties: {
    caseId: UUID,
    externalRunId: UUID,
    proposalKey: { type: 'string', pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' },
    type: { type: 'string', maxLength: 100, pattern: ACTION_TYPE_PATTERN_SOURCE },
    target: { type: 'object' },
    payload: { type: 'object' },
    reason: { type: 'string', minLength: 1, maxLength: 4000 },
    compensation: { type: ['object', 'null'] },
    /** An n8n workflow's resume URL, called once the action is decided and carried out (ADR 0024). */
    callbackUrl: { type: 'string', minLength: 1, maxLength: 2000 },
  },
} as const;

interface ActionsQuerystring {
  readyOnly?: boolean;
  status?: ActionStatus;
  caseId?: string;
  limit: number;
}

const ACTIONS_QUERYSTRING = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: [...ACTION_STATUSES] },
    readyOnly: { type: 'boolean' },
    caseId: UUID,
    limit: { type: 'integer', minimum: 1, maximum: 1000, default: 200 },
  },
} as const;

interface DecisionBody {
  revision?: number;
  comment?: string;
}

const DECISION_SCHEMA = {
  params: ID_PARAMS,
  body: {
    type: 'object',
    additionalProperties: false,
    properties: { revision: { type: 'integer', minimum: 1 }, comment: { type: 'string', maxLength: 4000 } },
  },
} as const;

interface AmendBody {
  target?: JsonObject;
  payload?: JsonObject;
  comment?: string;
}

const AMEND_BODY = {
  type: 'object',
  additionalProperties: false,
  minProperties: 1,
  properties: {
    target: { type: 'object' },
    payload: { type: 'object' },
    comment: { type: 'string', maxLength: 4000 },
  },
} as const;

/** Agents propose; approvers amend and decide; everyone logged in can read. */
export const actionRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor', 'action') };

  api.get<{ Querystring: ActionsQuerystring }>('/actions', {
    onRequest: requireRole('auditor', 'work'), schema: { querystring: ACTIONS_QUERYSTRING },
  }, async request => {
    const { actions } = servicesOf(request);
    const repositories = visibleRepositories(request);
    const { readyOnly, caseId, status, limit } = request.query;
    if (!readyOnly) return actions.withReviewStatus(await actions.list(request.query, repositories));
    if (status && status !== 'queued') return [];
    const queue = await actions.queue(repositories, caseId);
    return queue.filter(action => !action.decisionHold).slice(0, limit);
  });

  api.post<{ Body: ProposeActionBody }>(
    '/actions',
    // onRequest runs before the body is parsed: unauthenticated callers learn nothing about the schema.
    { schema: { body: PROPOSE_ACTION_BODY }, onRequest: requireAgent('work') },
    async (request, reply) => {
      const { agent, run } = agentCallerOf(request);
      const action = await servicesOf(request).actions.propose({ ...request.body, agentId: agent.id, runId: run?.id ?? null });
      // A retry can arrive after a human amendment. Return only the submitting worker's receipt.
      if (request.body.proposalKey) return { id: action.id, status: action.status };
      return reply.code(201).send(action);
    },
  );

  api.get<{ Params: IdParams }>('/actions/:id', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).actions.get(request.params.id),
  );

  api.get<{ Params: IdParams }>('/actions/:id/outcome', { onRequest: requireAgent('action'), schema: { params: ID_PARAMS } },
    request => servicesOf(request).callbacks.outcome(request.params.id, agentCallerOf(request)));

  api.get<{ Params: IdParams }>('/actions/:id/review-gate', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).planReviewGate(request.params.id),
  );

  const decisionOptions = {
    onRequest: requireRole('approver', 'action'),
    schema: DECISION_SCHEMA,
    // Map legacy decisions without a revision to the same refresh conflict as stale links.
    preValidation: async (request: { body: unknown }) => {
      request.body ??= {};
    },
  };

  for (const [verb, approve] of [
    ['approve', true],
    ['reject', false],
  ] as const) {
    api.post<{ Params: IdParams; Body: DecisionBody }>(`/actions/:id/${verb}`, decisionOptions, async (request) =>
      servicesOf(request).actions.decide(request.params.id, { approve, revision: request.body.revision, by: actorOf(humanOf(request).user), comment: request.body.comment }),
    );
  }

  api.post<{ Params: IdParams; Body: { attemptId: string; outcome: 'observed' | 'absent'; note: string } }>(
    '/actions/:id/reconcile',
    { onRequest: requireRole('admin', 'action'), schema: { params: ID_PARAMS, body: {
      type: 'object', additionalProperties: false, required: ['attemptId', 'outcome', 'note'],
      properties: {
        attemptId: { type: 'string', maxLength: 60 },
        outcome: { type: 'string', enum: ['observed', 'absent'] },
        note: { type: 'string', minLength: 1, maxLength: 500 },
      },
    } } },
    async request => servicesOf(request).actions.reconcile(request.params.id, { ...request.body, by: actorOf(humanOf(request).user) }),
  );

  api.post<{ Params: IdParams; Body: AmendBody }>(
    '/actions/:id/amend',
    { onRequest: requireRole('approver', 'action'), schema: { params: ID_PARAMS, body: AMEND_BODY } },
    async (request) => servicesOf(request).actions.amend(request.params.id, { ...request.body, by: actorOf(humanOf(request).user) }),
  );
};
