import { ACTION_TYPE_PATTERN_SOURCE, AGENT_ID_PATTERN_SOURCE, type JsonObject } from '@trimtab/core';
import {
  getAction,
  getCase,
  listActionsForCase,
  NotFoundError,
  openCase,
  proposeAction,
  readAudit,
  verifyAudit,
  type Pool,
} from '@trimtab/db';
import Fastify, { type FastifyInstance } from 'fastify';

const UUID = { type: 'string', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' } as const;
const ID_PARAMS = { type: 'object', required: ['id'], properties: { id: UUID } } as const;

interface OpenCaseBody {
  title: string;
  source?: string;
}

interface ProposeActionBody {
  caseId: string;
  agentId: string;
  type: string;
  target: JsonObject;
  payload: JsonObject;
  reason: string;
  compensation?: JsonObject | null;
}

interface AuditQuerystring {
  afterSeq: number;
  limit: number;
  caseId?: string;
}

export interface AppOptions {
  pool: Pool;
  logger?: boolean;
}

export function buildApp({ pool, logger = false }: AppOptions): FastifyInstance {
  // Reject unknown fields instead of silently dropping them (Fastify's default).
  const app = Fastify({ logger, ajv: { customOptions: { removeAdditional: false } } });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof NotFoundError) return reply.code(404).send({ error: error.message });
    const status = (error as { statusCode?: number }).statusCode;
    if (status !== undefined && status >= 400 && status < 500) {
      return reply.code(status).send({ error: (error as Error).message });
    }
    request.log.error(error);
    return reply.code(500).send({ error: 'Internal error' });
  });

  app.get('/health', async () => ({ ok: true }));

  app.post<{ Body: OpenCaseBody }>(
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

  app.get<{ Params: { id: string } }>('/cases/:id', { schema: { params: ID_PARAMS } }, async (request) =>
    getCase(pool, request.params.id),
  );

  app.get<{ Params: { id: string } }>('/cases/:id/actions', { schema: { params: ID_PARAMS } }, async (request) => {
    await getCase(pool, request.params.id);
    return listActionsForCase(pool, request.params.id);
  });

  app.post<{ Body: ProposeActionBody }>(
    '/actions',
    {
      schema: {
        body: {
          type: 'object',
          required: ['caseId', 'agentId', 'type', 'target', 'payload', 'reason'],
          additionalProperties: false,
          properties: {
            caseId: UUID,
            agentId: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE },
            type: { type: 'string', maxLength: 100, pattern: ACTION_TYPE_PATTERN_SOURCE },
            target: { type: 'object' },
            payload: { type: 'object' },
            reason: { type: 'string', minLength: 1, maxLength: 4000 },
            compensation: { type: ['object', 'null'] },
          },
        },
      },
    },
    async (request, reply) => reply.code(201).send(await proposeAction(pool, request.body)),
  );

  app.get<{ Params: { id: string } }>('/actions/:id', { schema: { params: ID_PARAMS } }, async (request) =>
    getAction(pool, request.params.id),
  );

  app.get<{ Querystring: AuditQuerystring }>(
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

  app.get('/audit/verify', async () => {
    const result = await verifyAudit(pool);
    return result.ok
      ? { ok: true, checked: result.checked, lastSeq: result.cursor.nextSeq - 1, lastHash: result.cursor.prevHash }
      : { ok: false, checked: result.checked, seq: result.seq, reason: result.reason };
  });

  return app;
}
