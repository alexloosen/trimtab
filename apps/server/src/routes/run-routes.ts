import { actorOf, AGENT_ID_PATTERN_SOURCE, AGENT_RUNTIMES, isRunActive, RUNTIME_NAMES, type AgentRuntime, type ModelPricing } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { humanOf, requireRole, servicesOf, visibleRepositories } from './auth.ts';
import { ID_PARAMS, type IdParams } from './schemas.ts';

interface StartRunBody {
  agentId: string;
  task: string;
  repo?: string;
  pr?: number;
  headSha?: string;
}

const START_RUN_BODY = {
  type: 'object',
  required: ['agentId', 'task'],
  additionalProperties: false,
  properties: {
    agentId: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE },
    task: { type: 'string', minLength: 1, maxLength: 20000 },
    repo: { type: 'string', minLength: 1, maxLength: 200 },
    pr: { type: 'integer', minimum: 1 },
    headSha: { type: 'string', pattern: '^[a-f0-9]{40}$' },
  },
} as const;

interface AssignBody {
  runtime: AgentRuntime;
  model: string | null;
  pricing: ModelPricing | null;
}

const USD_PER_MTOK = { type: 'number', minimum: 0, maximum: 1_000_000 } as const;

const ASSIGN_BODY = {
  type: 'object',
  required: ['runtime', 'model', 'pricing'],
  additionalProperties: false,
  properties: {
    runtime: { enum: AGENT_RUNTIMES },
    model: { type: ['string', 'null'], maxLength: 100 },
    pricing: {
      anyOf: [
        { type: 'null' },
        {
          type: 'object',
          required: ['inputUsdPerMTok', 'outputUsdPerMTok'],
          additionalProperties: false,
          properties: { inputUsdPerMTok: USD_PER_MTOK, outputUsdPerMTok: USD_PER_MTOK },
        },
      ],
    },
  },
} as const;

interface AssignAllBody extends AssignBody {
  scope?: 'managed' | 'all';
}

const ASSIGN_ALL_BODY = {
  type: 'object',
  required: ['runtime', 'model', 'pricing'],
  additionalProperties: false,
  properties: {
    ...ASSIGN_BODY.properties,
    scope: { enum: ['managed', 'all'] },
  },
} as const;

/**
 * Agent runs (ADR 0010): approvers start and cancel them; everyone logged in sees them. Admins set
 * which runtime and model each agent works with (ADR 0028).
 */
export const runRoutes: FastifyPluginAsync = async (api) => {
  const read = { onRequest: requireRole('auditor') };
  const readRun = { onRequest: requireRole('auditor', 'run') };

  // The roles without their instructions: those are in the repository.
  api.get('/runner', { onRequest: requireRole('auditor', 'work') }, async (request) => {
    const { runs, projects } = servicesOf(request);
    const repos = visibleRepositories(request);
    const visible = (id: string) => !repos || repos.includes(projects.agentRepository(id) ?? '');
    const access = runs.runtimeAccess();
    return {
      enabled: runs.enabled,
      ...(runs.requiresIsolation ? { isolated: true } : {}),
      repos: runs.repos().filter(repo => !repos || repos.includes(repo)),
      // Available: set up here and able to authenticate; access says how (ADR 0032).
      runtimes: AGENT_RUNTIMES.map((id) => ({ id, name: RUNTIME_NAMES[id], setUp: access.has(id), access: access.get(id) ?? null, available: (access.get(id) ?? null) !== null })),
      roles: (await runs.assignments()).filter(({ role }) => visible(role.id)).map(({ role: { id, description, workspace, tools, allow, runtime, model }, assignment }) => ({
        id,
        repository: projects.agentRepository(id),
        description,
        workspace,
        tools,
        allow,
        // What the role file says, and what it works with now.
        defaults: { runtime, model },
        assignment,
      })),
      // Every agent with a role or an assignment, for the agents list.
      worksWith: (await runs.worksWith()).filter(item => visible(item.agentId)),
    };
  });

  api.get<{ Querystring: { refresh?: string } }>('/runner/models', read, async (request) =>
    servicesOf(request).runs.models(request.query.refresh === 'true' || request.query.refresh === '1'),
  );

  api.put<{ Body: AssignAllBody }>(
    '/agents/assignment',
    { onRequest: requireRole('admin'), schema: { body: ASSIGN_ALL_BODY } },
    async (request) => servicesOf(request).runs.assignAll({ ...request.body, by: actorOf(humanOf(request).user) }),
  );

  api.put<{ Params: { id: string }; Body: AssignBody }>(
    '/agents/:id/assignment',
    {
      onRequest: requireRole('admin'),
      schema: { params: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: AGENT_ID_PATTERN_SOURCE } } }, body: ASSIGN_BODY },
    },
    async (request) => servicesOf(request).runs.assign({ ...request.body, agentId: request.params.id, by: actorOf(humanOf(request).user) }),
  );

  api.get<{ Params: IdParams }>('/cases/:id/runs', { onRequest: requireRole('auditor', 'case'), schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).runs.ofCase(request.params.id),
  );

  api.post<{ Params: IdParams; Body: StartRunBody }>(
    '/cases/:id/runs',
    { onRequest: requireRole('approver', 'case'), schema: { params: ID_PARAMS, body: START_RUN_BODY } },
    async (request, reply) => {
      const run = await servicesOf(request).runs.start({ ...request.body, caseId: request.params.id, by: actorOf(humanOf(request).user) });
      return reply.code(201).send(run);
    },
  );

  api.get<{ Params: IdParams }>('/runs/:id', { ...readRun, schema: { params: ID_PARAMS } }, async (request) => servicesOf(request).runs.get(request.params.id));

  api.get<{ Params: IdParams }>('/runs/:id/output', { ...readRun, schema: { params: ID_PARAMS } }, async (request) => {
    const { run, chunks } = await servicesOf(request).runs.outputOf(request.params.id);
    return { runId: run.id, status: run.status, active: isRunActive(run.status), chunks };
  });

  api.get<{ Params: IdParams }>('/runs/:id/stream', { ...readRun, schema: { params: ID_PARAMS } }, async (request, reply) => {
    const runs = servicesOf(request).runs;
    const { run, chunks } = await runs.outputOf(request.params.id);

    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
    });

    const writeEvent = (event: string, data: unknown) => {
      if (!reply.raw.writableEnded) reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    for (const chunk of chunks) writeEvent('chunk', chunk);

    if (!isRunActive(run.status)) {
      writeEvent('done', { status: run.status });
      reply.raw.end();
      return;
    }

    let closed = false;
    const keepAlive = setInterval(() => {
      if (!reply.raw.writableEnded) reply.raw.write(': keepalive\n\n');
    }, 15_000);
    keepAlive.unref();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearInterval(keepAlive);
      unsubscribe();
      if (!reply.raw.writableEnded) reply.raw.end();
    };

    const unsubscribe = runs.subscribeOutput(
      run.id,
      (chunk) => writeEvent('chunk', chunk),
      (status) => {
        writeEvent('done', { status });
        cleanup();
      },
    );

    request.raw.on('close', cleanup);
  });

  api.post<{ Params: IdParams }>('/runs/:id/cancel', { onRequest: requireRole('approver', 'run'), schema: { params: ID_PARAMS } }, async (request) =>
    servicesOf(request).runs.cancel(request.params.id, actorOf(humanOf(request).user)),
  );
};
