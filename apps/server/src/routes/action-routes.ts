import { ACTION_STATUSES, ACTION_TYPE_PATTERN_SOURCE, actorOf, type ActionStatus, type JsonObject } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { Services } from '../services/index.ts';
import { agentCallerOf, humanOf, requireAgent, requireRole } from './auth.ts';
import { ID_PARAMS, UUID, type IdParams } from './schemas.ts';

/** The proposing agent is not part of the body: it is whoever the bearer token belongs to. */
interface ProposeActionBody {
  caseId: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  reason: string;
  compensation?: JsonObject | null;
}

const PROPOSE_ACTION_BODY = {
  type: 'object',
  required: ['caseId', 'type', 'target', 'payload', 'reason'],
  additionalProperties: false,
  properties: {
    caseId: UUID,
    type: { type: 'string', maxLength: 100, pattern: ACTION_TYPE_PATTERN_SOURCE },
    target: { type: 'object' },
    payload: { type: 'object' },
    reason: { type: 'string', minLength: 1, maxLength: 4000 },
    compensation: { type: ['object', 'null'] },
  },
} as const;

interface ActionsQuerystring {
  status?: ActionStatus;
  caseId?: string;
  limit: number;
}

const ACTIONS_QUERYSTRING = {
  type: 'object',
  additionalProperties: false,
  properties: {
    status: { type: 'string', enum: [...ACTION_STATUSES] },
    caseId: UUID,
    limit: { type: 'integer', minimum: 1, maximum: 1000, default: 200 },
  },
} as const;

interface DecisionBody {
  comment?: string;
}

const DECISION_SCHEMA = {
  params: ID_PARAMS,
  body: {
    type: 'object',
    additionalProperties: false,
    properties: { comment: { type: 'string', maxLength: 4000 } },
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
export const actionRoutes: FastifyPluginAsync<{ services: Services }> = async (api, { services }) => {
  const read = { onRequest: requireRole('auditor') };

  api.get<{ Querystring: ActionsQuerystring }>('/actions', { ...read, schema: { querystring: ACTIONS_QUERYSTRING } }, async (request) =>
    services.actions.list(request.query),
  );

  api.post<{ Body: ProposeActionBody }>(
    '/actions',
    // onRequest runs before the body is parsed: unauthenticated callers learn nothing about the schema.
    { schema: { body: PROPOSE_ACTION_BODY }, onRequest: requireAgent() },
    async (request, reply) => {
      const { agent, run } = agentCallerOf(request);
      const action = await services.actions.propose({ ...request.body, agentId: agent.id, runId: run?.id ?? null });
      return reply.code(201).send(action);
    },
  );

  api.get<{ Params: IdParams }>('/actions/:id', { ...read, schema: { params: ID_PARAMS } }, async (request) =>
    services.actions.get(request.params.id),
  );

  const decisionOptions = {
    onRequest: requireRole('approver'),
    schema: DECISION_SCHEMA,
    // The comment is optional, so a request without any body is fine.
    preValidation: async (request: { body: unknown }) => {
      request.body ??= {};
    },
  };

  for (const [verb, approve] of [
    ['approve', true],
    ['reject', false],
  ] as const) {
    api.post<{ Params: IdParams; Body: DecisionBody }>(`/actions/:id/${verb}`, decisionOptions, async (request) =>
      services.actions.decide(request.params.id, { approve, by: actorOf(humanOf(request).user), comment: request.body.comment }),
    );
  }

  api.post<{ Params: IdParams; Body: AmendBody }>(
    '/actions/:id/amend',
    { onRequest: requireRole('approver'), schema: { params: ID_PARAMS, body: AMEND_BODY } },
    async (request) => services.actions.amend(request.params.id, { ...request.body, by: actorOf(humanOf(request).user) }),
  );
};
