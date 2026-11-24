import { existsSync } from 'node:fs';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { Pool } from '@trimtab/db';
import type { Policy } from '@trimtab/policy';
import Fastify, { type FastifyInstance } from 'fastify';
import { actionRoutes } from './routes/action-routes.ts';
import { agentRoutes } from './routes/agent-routes.ts';
import { auditRoutes } from './routes/audit-routes.ts';
import { identifyCaller } from './routes/auth.ts';
import { authRoutes } from './routes/auth-routes.ts';
import { caseRoutes } from './routes/case-routes.ts';
import { handleError } from './routes/errors.ts';
import { metaRoutes } from './routes/meta-routes.ts';
import { userRoutes } from './routes/user-routes.ts';
import { createServices, DEFAULT_AUTH_OPTIONS } from './services/index.ts';

export interface AppOptions {
  pool: Pool;
  policy: Policy;
  /** Send the session cookie only over HTTPS. */
  secureCookies?: boolean;
  sessionHours?: number;
  /** Serve the built console from here at /, if the directory exists. */
  consoleDir?: string;
  logger?: boolean;
}

/** Wires the services to the HTTP adapter: the REST API under /api and, if built, the console at /. */
export function buildApp(options: AppOptions): FastifyInstance {
  const { pool, policy, secureCookies = false, sessionHours = DEFAULT_AUTH_OPTIONS.sessionHours, consoleDir, logger = false } = options;
  // Reject unknown fields instead of silently dropping them (Fastify's default).
  const app = Fastify({ logger, ajv: { customOptions: { removeAdditional: false } } });
  const services = createServices(pool, policy, { sessionHours });

  app.setErrorHandler(handleError);
  app.register(fastifyCookie);

  app.register(
    async (api) => {
      // Identifies agent or human first; each route then declares whom it accepts (see routes/auth.ts).
      api.addHook('onRequest', identifyCaller(services));
      await api.register(metaRoutes, { services });
      await api.register(authRoutes, { services, secureCookies });
      await api.register(userRoutes, { services });
      await api.register(agentRoutes, { services });
      await api.register(caseRoutes, { services });
      await api.register(actionRoutes, { services });
      await api.register(auditRoutes, { services });
    },
    { prefix: '/api' },
  );

  if (consoleDir && existsSync(consoleDir)) {
    app.register(fastifyStatic, { root: consoleDir });
  }

  return app;
}
