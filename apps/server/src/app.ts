import { existsSync } from 'node:fs';
import fastifyStatic from '@fastify/static';
import type { Actor } from '@trimtab/core';
import type { Pool } from '@trimtab/db';
import type { Policy } from '@trimtab/policy';
import Fastify, { type FastifyInstance } from 'fastify';
import { actionRoutes } from './routes/action-routes.ts';
import { agentRoutes } from './routes/agent-routes.ts';
import { auditRoutes } from './routes/audit-routes.ts';
import { caseRoutes } from './routes/case-routes.ts';
import { handleError } from './routes/errors.ts';
import { metaRoutes } from './routes/meta-routes.ts';
import { createServices } from './services/index.ts';

export interface AppOptions {
  pool: Pool;
  policy: Policy;
  /** The human recorded for approvals and rejections; null refuses decisions. */
  operator: Actor | null;
  /** Serve the built console from here at /, if the directory exists. */
  consoleDir?: string;
  logger?: boolean;
}

/** Wires the services to the HTTP adapter: the REST API under /api and, if built, the console at /. */
export function buildApp({ pool, policy, operator, consoleDir, logger = false }: AppOptions): FastifyInstance {
  // Reject unknown fields instead of silently dropping them (Fastify's default).
  const app = Fastify({ logger, ajv: { customOptions: { removeAdditional: false } } });
  const services = createServices(pool, policy);

  app.setErrorHandler(handleError);

  app.register(
    async (api) => {
      await api.register(metaRoutes, { services, operator });
      await api.register(agentRoutes, { services });
      await api.register(caseRoutes, { services });
      await api.register(actionRoutes, { services, operator });
      await api.register(auditRoutes, { services });
    },
    { prefix: '/api' },
  );

  if (consoleDir && existsSync(consoleDir)) {
    app.register(fastifyStatic, { root: consoleDir });
  }

  return app;
}
