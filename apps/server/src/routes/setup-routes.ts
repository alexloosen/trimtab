import {
  actorOf,
  ACTOR_ID_PATTERN_SOURCE,
  AGENT_RUNTIMES,
  type GithubConfigUpdate,
  type GithubTestRequest,
  type MailConfigUpdate,
  type MailTestRequest,
  type N8nConfigUpdate,
  type N8nTestRequest,
  type PipelineConfigUpdate,
  type RoleConfigUpdate,
  type RuntimesConfigUpdate,
} from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import type { SettingUpdate } from '../services/index.ts';
import type { TenantServices } from '../tenant-services.ts';
import { humanOf, requireRole, servicesOf } from './auth.ts';

export interface SetupRouteOptions {
  tenants: TenantServices;
}

const CONNECTOR_PARAMS = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: '^[a-z0-9-]{1,50}$' } },
} as const;

const ROLE_PARAMS = {
  type: 'object',
  required: ['id'],
  properties: { id: { type: 'string', pattern: ACTOR_ID_PATTERN_SOURCE } },
} as const;

const SETTINGS_BODY = {
  type: 'object',
  required: ['changes'],
  additionalProperties: false,
  properties: {
    changes: {
      type: 'array',
      minItems: 1,
      maxItems: 100,
      items: {
        type: 'object',
        required: ['key', 'value'],
        additionalProperties: false,
        properties: {
          key: { type: 'string', minLength: 1, maxLength: 120 },
          value: { type: ['string', 'null'], maxLength: 200_000 },
        },
      },
    },
  },
} as const;

const MAIL_CONFIG_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    smtp: {
      type: 'object',
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        host: { type: 'string', maxLength: 255 },
        port: { type: ['integer', 'null'], minimum: 1, maximum: 65535 },
        secure: { type: ['boolean', 'null'] },
        user: { type: 'string', maxLength: 255 },
        password: { type: ['string', 'null'], maxLength: 2000 },
        from: { type: 'string', maxLength: 255 },
        simulateAgents: { type: 'boolean' },
      },
    },
    imap: {
      type: 'object',
      additionalProperties: false,
      properties: {
        enabled: { type: 'boolean' },
        host: { type: 'string', maxLength: 255 },
        port: { type: ['integer', 'null'], minimum: 1, maximum: 65535 },
        secure: { type: ['boolean', 'null'] },
        user: { type: 'string', maxLength: 255 },
        password: { type: ['string', 'null'], maxLength: 2000 },
        mailbox: { type: 'string', maxLength: 255 },
        draftsMailbox: { type: 'string', maxLength: 255 },
        pollSeconds: { type: ['integer', 'null'], minimum: 1, maximum: 86400 },
        opensCases: { type: 'boolean' },
      },
    },
  },
} as const;

const GITHUB_CONFIG_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean' },
    token: { type: ['string', 'null'], maxLength: 2000 },
    repos: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 200 } },
    pollSeconds: { type: ['integer', 'null'], minimum: 1, maximum: 86400 },
    apiUrl: { type: 'string', maxLength: 500 },
    gitUrl: { type: 'string', maxLength: 500 },
    syncIssues: { type: 'boolean' },
    issueLabels: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 100 } },
  },
} as const;

const N8N_ACTION_TYPE_SCHEMA = {
  type: 'object',
  required: ['type', 'description', 'target', 'payload', 'webhook'],
  additionalProperties: false,
  properties: {
    type: { type: 'string', minLength: 1, maxLength: 120 },
    description: { type: 'string', minLength: 1, maxLength: 1000 },
    target: { type: 'object' },
    payload: { type: 'object' },
    webhook: { type: 'string', minLength: 1, maxLength: 500 },
    undo: { type: 'string', maxLength: 500 },
    undoHow: { type: 'string', maxLength: 500 },
    undoRestores: { type: 'boolean' },
    readOnly: { type: 'boolean' },
  },
} as const;

const N8N_CONFIG_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean' },
    baseUrl: { type: 'string', maxLength: 500 },
    secret: { type: ['string', 'null'], maxLength: 2000 },
    token: { type: ['string', 'null'], maxLength: 2000 },
    timeoutSeconds: { type: ['integer', 'null'], minimum: 1, maximum: 3600 },
    types: { type: 'array', maxItems: 200, items: N8N_ACTION_TYPE_SCHEMA },
    rawYaml: { type: ['string', 'null'], maxLength: 200_000 },
  },
} as const;

const RUNTIMES_CONFIG_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'array', items: { enum: AGENT_RUNTIMES } },
    apiKeys: {
      type: 'object',
      additionalProperties: false,
      properties: {
        'claude-code': { type: ['string', 'null'], maxLength: 2000 },
        codex: { type: ['string', 'null'], maxLength: 2000 },
        gemini: { type: ['string', 'null'], maxLength: 2000 },
      },
    },
    limits: {
      type: 'object',
      additionalProperties: false,
      properties: {
        concurrency: { type: 'integer', minimum: 1, maximum: 64 },
        timeoutMinutes: { type: 'integer', minimum: 1, maximum: 1440 },
        maxBudgetUsd: { type: ['number', 'null'], minimum: 0.01, maximum: 100_000 },
      },
    },
  },
} as const;

const PIPELINE_RULE_SCHEMA = {
  type: 'object',
  required: ['name', 'stage', 'on'],
  oneOf: [
    { required: ['run', 'task'], not: { required: ['propose'] } },
    { required: ['propose'], not: { anyOf: [{ required: ['run'] }, { required: ['task'] }] } },
  ],
  additionalProperties: false,
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 120 },
    stage: { type: 'string', minLength: 1, maxLength: 120 },
    on: { type: 'string', minLength: 1, maxLength: 120 },
    when: { type: 'object' },
    propose: {
      type: 'object',
      required: ['type', 'agent', 'reason'],
      additionalProperties: false,
      properties: {
        type: { const: 'pr.merge' },
        agent: { type: 'string', minLength: 1, maxLength: 120 },
        reason: { type: 'string', minLength: 1, maxLength: 20_000 },
        method: { enum: ['merge', 'squash', 'rebase'] },
      },
    },
    run: { type: 'string', minLength: 1, maxLength: 120 },
    task: { type: 'string', minLength: 1, maxLength: 20_000 },
  },
} as const;

const PIPELINE_CONFIG_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    enabled: { type: 'boolean' },
    id: { type: 'string', minLength: 1, maxLength: 120 },
    description: { type: 'string', maxLength: 2000 },
    maxRunsPerCase: { type: 'integer', minimum: 1, maximum: 1000 },
    maxUsdPerDay: { type: ['number', 'null'], minimum: 0.01, maximum: 100_000 },
    rules: { type: 'array', maxItems: 200, items: PIPELINE_RULE_SCHEMA },
    rawYaml: { type: ['string', 'null'], maxLength: 200_000 },
  },
} as const;

const ROLE_CONFIG_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    description: { type: 'string', maxLength: 1000 },
    tools: { type: 'array', maxItems: 50, items: { type: 'string', minLength: 1, maxLength: 120 } },
    allow: { type: 'array', maxItems: 100, items: { type: 'string', minLength: 1, maxLength: 200 } },
    workspace: { type: 'boolean' },
    runtime: { enum: AGENT_RUNTIMES },
    model: { type: ['string', 'null'], maxLength: 100 },
    instructions: { type: 'string', maxLength: 100_000 },
    rawMarkdown: { type: 'string', maxLength: 200_000 },
  },
} as const;

const MAIL_TEST_BODY = {
  type: 'object',
  required: ['target'],
  additionalProperties: false,
  properties: {
    target: { enum: ['smtp', 'imap'] },
    host: { type: 'string', maxLength: 255 },
    port: { type: ['integer', 'null'], minimum: 1, maximum: 65535 },
    secure: { type: ['boolean', 'null'] },
    user: { type: 'string', maxLength: 255 },
    password: { type: ['string', 'null'], maxLength: 2000 },
    mailbox: { type: 'string', maxLength: 255 },
  },
} as const;

const GITHUB_TEST_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    token: { type: ['string', 'null'], maxLength: 2000 },
    repos: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 200 } },
    apiUrl: { type: 'string', maxLength: 500 },
  },
} as const;

const N8N_TEST_BODY = {
  type: 'object',
  additionalProperties: false,
  properties: {
    baseUrl: { type: 'string', maxLength: 500 },
  },
} as const;

/**
 * What the tenant is connected to and how it is configured. Everyone logged in may inspect
 * connectors and areas (`/setup`); only admins inspect or change structured configuration
 * (`/config/*`, `/settings`) and test connections.
 */
export const setupRoutes: FastifyPluginAsync<SetupRouteOptions> = async (api, { tenants }) => {
  const read = { onRequest: requireRole('auditor') };
  const admin = { onRequest: requireRole('admin') };

  api.get('/setup', read, async (request) => {
    const { setup } = servicesOf(request);
    return { connectors: await setup.connectors(), areas: setup.areas() };
  });

  api.post<{ Params: { id: string } }>('/connectors/:id/check', { ...admin, schema: { params: CONNECTOR_PARAMS } }, async (request) =>
    servicesOf(request).setup.check(request.params.id),
  );

  // Structured configuration API (returns freshly reloaded state after every save).
  api.get('/config', admin, async (request) => servicesOf(request).config.overview());

  api.put<{ Body: MailConfigUpdate }>('/config/mail', { ...admin, schema: { body: MAIL_CONFIG_BODY } }, async (request) => {
    const current = servicesOf(request);
    await current.config.updateMail(request.body, actorOf(humanOf(request).user));
    return (await tenants.get(current.tenantId)).config.overview();
  });

  api.put<{ Body: GithubConfigUpdate }>('/config/github', { ...admin, schema: { body: GITHUB_CONFIG_BODY } }, async (request) => {
    const current = servicesOf(request);
    await current.config.updateGithub(request.body, actorOf(humanOf(request).user));
    return (await tenants.get(current.tenantId)).config.overview();
  });

  api.put<{ Body: N8nConfigUpdate }>('/config/n8n', { ...admin, schema: { body: N8N_CONFIG_BODY } }, async (request) => {
    const current = servicesOf(request);
    await current.config.updateN8n(request.body, actorOf(humanOf(request).user));
    return (await tenants.get(current.tenantId)).config.overview();
  });

  api.put<{ Body: RuntimesConfigUpdate }>('/config/runtimes', { ...admin, schema: { body: RUNTIMES_CONFIG_BODY } }, async (request) => {
    const current = servicesOf(request);
    await current.config.updateRuntimes(request.body, actorOf(humanOf(request).user));
    return (await tenants.get(current.tenantId)).config.overview();
  });

  api.put<{ Body: PipelineConfigUpdate }>('/config/pipeline', { ...admin, schema: { body: PIPELINE_CONFIG_BODY } }, async (request) => {
    const current = servicesOf(request);
    await current.config.updatePipeline(request.body, actorOf(humanOf(request).user));
    return (await tenants.get(current.tenantId)).config.overview();
  });

  api.put<{ Params: { id: string }; Body: RoleConfigUpdate }>(
    '/config/roles/:id',
    { ...admin, schema: { params: ROLE_PARAMS, body: ROLE_CONFIG_BODY } },
    async (request) => {
      const current = servicesOf(request);
      await current.config.upsertRole(request.params.id, request.body, actorOf(humanOf(request).user));
      return (await tenants.get(current.tenantId)).config.overview();
    },
  );

  api.delete<{ Params: { id: string } }>('/config/roles/:id', { ...admin, schema: { params: ROLE_PARAMS } }, async (request) => {
    const current = servicesOf(request);
    await current.config.deleteRole(request.params.id, actorOf(humanOf(request).user));
    return (await tenants.get(current.tenantId)).config.overview();
  });

  // Dry-run connection tests (use submitted form inputs merged with stored secrets, never save).
  api.post<{ Body: MailTestRequest }>('/config/mail/test', { ...admin, schema: { body: MAIL_TEST_BODY } }, async (request) =>
    servicesOf(request).config.testMail(request.body),
  );

  api.post<{ Body: GithubTestRequest }>('/config/github/test', { ...admin, schema: { body: GITHUB_TEST_BODY } }, async (request) =>
    servicesOf(request).config.testGithub(request.body),
  );

  api.post<{ Body: N8nTestRequest }>('/config/n8n/test', { ...admin, schema: { body: N8N_TEST_BODY } }, async (request) =>
    servicesOf(request).config.testN8n(request.body),
  );

  // Low-level key/value settings API (kept for file variable references and backwards compatibility).
  api.get('/settings', admin, async (request) => servicesOf(request).settings.overview());

  api.put<{ Body: { changes: SettingUpdate[] } }>('/settings', { ...admin, schema: { body: SETTINGS_BODY } }, async (request) => {
    const current = servicesOf(request);
    await current.settings.update(request.body.changes, actorOf(humanOf(request).user));
    return (await tenants.get(current.tenantId)).settings.overview();
  });

  // Answers before the server goes down; the console waits for it to come back (ADR 0033).
  api.post('/server/restart', admin, async (request, reply) => {
    await servicesOf(request).settings.restart(actorOf(humanOf(request).user));
    return reply.code(202).send({ restarting: true });
  });
};
