import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import { ACTION_STATUSES, ACTION_TYPE_PATTERN_SOURCE, ACTOR_ID_PATTERN_SOURCE, type ActionStatus, type Actor, type JsonObject } from '@trimtab/core';
import {
  ConflictError,
  decideAction,
  getAction,
  getCase,
  listActions,
  listActionsForCase,
  listCases,
  NotFoundError,
  openCase,
  proposeAction,
  readAudit,
  verifyAudit,
  type Pool,
} from '@trimtab/db';
import { evaluate, type Policy } from '@trimtab/policy';
import Fastify, { type FastifyInstance, type FastifyReply } from 'fastify';

const UUID = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' } as const;
const ID_PARAMS = { type: 'object', required: ['id'], properties: { id: UUID } } as const;

interface OpenCaseBody {
  title: string;
  source?: string;
}

export interface ProposeActionBody {
  caseId: string;
  agentId: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  reason: string;
  compensation?: JsonObject | null;
}

interface DecisionBody {
  comment?: string;
}

interface ActionsQuerystring {
  status?: ActionStatus;
  caseId?: string;
  limit: number;
}

interface AuditQuerystring {
  afterSeq: number;
  limit: number;
  caseId?: string;
}

export interface AppOptions {
  pool: Pool;
  policy: Policy;
  /** The human recorded for approvals and rejections; null refuses decisions. */
  operator: Actor | null;
  /** Serve the built console from here at /, if the directory exists. */
  consoleDir?: string;
  logger?: boolean;
}

export function buildApp({ pool, policy, operator, consoleDir, logger = false }: AppOptions): FastifyInstance {
  // Reject unknown fields instead of silently dropping them (Fastify's default).
  const app = Fastify({ logger, ajv: { customOptions: { removeAdditional: false } } });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof NotFoundError) return reply.code(404).send({ error: error.message });
    if (error instanceof ConflictError) return reply.code(409).send({ error: error.message });
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.code(status).send({ error: (error as Error).message });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'Internal error' });
  });

  app.register(
    async (api) => {
      api.get('/health', async () => ({ ok: true }));

      api.get('/me', async () => ({ operator }));

      api.get('/policy', async () => policy);

      api.get('/cases', async () => listCases(pool));

      api.post<{ Body: OpenCaseBody }>(
        '/cases',
        {
          schema: {
            body: {
              type: 'object',
              required: ['title'],
              additionalProperties: false,
              properties: {
                title: { type: 'string', minLength: 1, maxLength: 500 },
                source: { type: 'string', minLength: 1, maxLength: 200 },
              },
            },
          },
        },
        async (request, reply) => {
          // Until there is authentication, the API itself is the actor.
          const created = await openCase(pool, { ...request.body, openedBy: { type: 'system', id: 'api' } });
          return reply.code(201).send(created);
        },
      );

      api.get<{ Params: { id: string } }>('/cases/:id', { schema: { params: ID_PARAMS } }, async (request) =>
        getCase(pool, request.params.id),
      );

      api.get<{ Params: { id: string } }>('/cases/:id/actions', { schema: { params: ID_PARAMS } }, async (request) => {
        await getCase(pool, request.params.id);
        return listActionsForCase(pool, request.params.id);
      });

      api.get<{ Querystring: ActionsQuerystring }>(
        '/actions',
        {
          schema: {
            querystring: {
              type: 'object',
              additionalProperties: false,
              properties: {
                status: { type: 'string', enum: [...ACTION_STATUSES] },
                caseId: UUID,
                limit: { type: 'integer', minimum: 1, maximum: 1000, default: 200 },
              },
            },
          },
        },
        async (request) => listActions(pool, request.query),
      );

      api.post<{ Body: ProposeActionBody }>(
        '/actions',
        {
          schema: {
            body: {
              type: 'object',
              required: ['caseId', 'agentId', 'type', 'target', 'payload', 'reason'],
              additionalProperties: false,
              properties: {
                caseId: UUID,
                agentId: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE },
                type: { type: 'string', maxLength: 100, pattern: ACTION_TYPE_PATTERN_SOURCE },
                target: { type: 'object' },
                payload: { type: 'object' },
                reason: { type: 'string', minLength: 1, maxLength: 4000 },
                compensation: { type: ['object', 'null'] },
              },
            },
          },
        },
        async (request, reply) => {
          const action = await proposeAction(pool, request.body, evaluate(policy, request.body));
          return reply.code(201).send(action);
        },
      );

      api.get<{ Params: { id: string } }>('/actions/:id', { schema: { params: ID_PARAMS } }, async (request) =>
        getAction(pool, request.params.id),
      );

      const decisionSchema = {
        params: ID_PARAMS,
        body: {
          type: 'object',
          additionalProperties: false,
          properties: { comment: { type: 'string', maxLength: 4000 } },
        },
      } as const;

      async function decide(id: string, approve: boolean, body: DecisionBody | undefined, reply: FastifyReply) {
        if (!operator) {
          return reply.code(403).send({ error: 'No operator is configured (TRIMTAB_OPERATOR), so nobody can be recorded as deciding.' });
        }
        const comment = body?.comment?.trim() || null;
        return decideAction(pool, id, { approve, by: operator, comment });
      }

      const decisionOptions = {
        schema: decisionSchema,
        // The comment is optional, so a request without any body is fine.
        preValidation: async (request: { body: unknown }) => {
          request.body ??= {};
        },
      };

      api.post<{ Params: { id: string }; Body: DecisionBody }>('/actions/:id/approve', decisionOptions, async (request, reply) =>
        decide(request.params.id, true, request.body, reply),
      );

      api.post<{ Params: { id: string }; Body: DecisionBody }>('/actions/:id/reject', decisionOptions, async (request, reply) =>
        decide(request.params.id, false, request.body, reply),
      );

      api.get<{ Querystring: AuditQuerystring }>(
        '/audit',
        {
          schema: {
            querystring: {
              type: 'object',
              additionalProperties: false,
              properties: {
                afterSeq: { type: 'integer', minimum: 0, default: 0 },
                limit: { type: 'integer', minimum: 1, maximum: 1000, default: 100 },
                caseId: UUID,
              },
            },
          },
        },
        async (request) => {
          const entries = await readAudit(pool, request.query);
          return { entries, nextAfterSeq: entries.at(-1)?.seq ?? request.query.afterSeq };
        },
      );

      api.get('/audit/verify', async () => {
        const result = await verifyAudit(pool);
        return result.ok
          ? { ok: true, checked: result.checked, lastSeq: result.cursor.nextSeq - 1, lastHash: result.cursor.prevHash }
          : { ok: false, checked: result.checked, seq: result.seq, reason: result.reason };
      });
    },
    { prefix: '/api' },
  );

  if (consoleDir && existsSync(consoleDir)) {
    app.register(fastifyStatic, { root: consoleDir });
  }

  return app;
}
