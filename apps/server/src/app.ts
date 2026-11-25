import { existsSync } from 'node:fs';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { ConnectorCatalog, GithubApi } from '@trimtab/connectors';
import type { Pool } from '@trimtab/db';
import type { Pipeline } from '@trimtab/pipeline';
import Fastify, { type FastifyInstance } from 'fastify';
import { actionRoutes } from './routes/action-routes.ts';
import { agentRoutes } from './routes/agent-routes.ts';
import { auditRoutes } from './routes/audit-routes.ts';
import { identifyCaller } from './routes/auth.ts';
import { authRoutes } from './routes/auth-routes.ts';
import { caseRoutes } from './routes/case-routes.ts';
import { PullRequestWatcher } from './github/pull-request-watcher.ts';
import { ImapMailWatcher, type ImapSettings } from './mail/imap-watcher.ts';
import { DEFAULT_MCP_OPTIONS, type McpOptions } from './mcp/mcp-server.ts';
import { handleError } from './routes/errors.ts';
import { executionRoutes } from './routes/execution-routes.ts';
import { incidentRoutes } from './routes/incident-routes.ts';
import { mcpRoutes } from './routes/mcp-routes.ts';
import { metaRoutes } from './routes/meta-routes.ts';
import { pipelineRoutes } from './routes/pipeline-routes.ts';
import { runRoutes } from './routes/run-routes.ts';
import { switchRoutes } from './routes/switch-routes.ts';
import { undoRoutes } from './routes/undo-routes.ts';
import { userRoutes } from './routes/user-routes.ts';
import {
  createServices,
  DEFAULT_ANCHORING_OPTIONS,
  DEFAULT_BREAKER_OPTIONS,
  DEFAULT_AUTH_OPTIONS,
  DEFAULT_EXECUTION_OPTIONS,
  DEFAULT_NOTIFICATION_OPTIONS,
  DEFAULT_PIPELINE_OPTIONS,
  DEFAULT_RUNNER_OPTIONS,
  type RunnerOptions,
  type AnchorSink,
  type PolicySource,
} from './services/index.ts';
import type { Mailer } from './mail/mailer.ts';

export interface AppOptions {
  pool: Pool;
  /** Where the policy comes from: in production the database (StoredPolicy, ADR 0018). */
  policy: PolicySource;
  /** The connectors that carry out actions; everything simulated by default. */
  catalog?: ConnectorCatalog;
  /**
   * Run the background jobs in this process: the executor loop, scheduled anchoring and the mail
   * watcher, all stopped when the app closes (anchoring once more on the way out). Off by default
   * so tests can drive execution and anchoring deterministically.
   */
  runBackgroundJobs?: boolean;
  /** Sends notification mails to approvers; without it, nobody is notified and replies can't decide. */
  mailer?: Mailer | null;
  /** Where people reach the console, for links in notification mails. */
  publicUrl?: string;
  /** Starting agents on cases (ADR 0010); off if not given. */
  runner?: Omit<RunnerOptions, 'onError'>;
  /** Starts runs when things happen on cases (ADR 0012), while background jobs run; needs the runner. */
  pipeline?: Pipeline | null;
  /** Where audit anchors are kept; in memory if not given. */
  anchors?: AnchorSink;
  anchorIntervalMs?: number;
  /** Inbound mail: the mailbox to watch while background jobs run, and how often. Off if not given. */
  mail?: { imap: ImapSettings; pollMs: number };
  /** Pull requests opened by actions: watched for reviews and merges while background jobs run. Off if not given. */
  github?: { api: GithubApi; pollMs: number };
  /** Send the session cookie only over HTTPS. */
  secureCookies?: boolean;
  sessionHours?: number;
  /** Options of the MCP endpoint for agents at /mcp. */
  mcp?: McpOptions;
  /** Serve the built console from here at /, if the directory exists. */
  consoleDir?: string;
  logger?: boolean;
}

/** Wires the services to the HTTP adapter: the REST API under /api and, if built, the console at /. */
export function buildApp(options: AppOptions): FastifyInstance {
  const { pool, policy, catalog, anchors, runBackgroundJobs = false, secureCookies = false, consoleDir, logger = false } = options;
  const sessionHours = options.sessionHours ?? DEFAULT_AUTH_OPTIONS.sessionHours;
  // Reject unknown fields instead of silently dropping them (Fastify's default).
  const app = Fastify({ logger, ajv: { customOptions: { removeAdditional: false } } });
  const services = createServices(pool, policy, {
    auth: { sessionHours },
    catalog,
    execution: { ...DEFAULT_EXECUTION_OPTIONS, onError: (error) => app.log.error(error, 'Executor error') },
    anchors,
    anchoring: {
      intervalMs: options.anchorIntervalMs ?? DEFAULT_ANCHORING_OPTIONS.intervalMs,
      onError: (error) => app.log.error(error, 'Anchoring error'),
    },
    runner: { ...(options.runner ?? DEFAULT_RUNNER_OPTIONS), onError: (error) => app.log.error(error, 'Runner error') },
    breakers: { ...DEFAULT_BREAKER_OPTIONS, onError: (error) => app.log.error(error, 'Breaker error') },
    trustRamp: { onError: (error) => app.log.error(error, 'Trust ramp error') },
    pipeline: { ...DEFAULT_PIPELINE_OPTIONS, pipeline: options.pipeline ?? null, onError: (error) => app.log.error(error, 'Pipeline error') },
    notifications: {
      ...DEFAULT_NOTIFICATION_OPTIONS,
      mailer: options.mailer ?? null,
      publicUrl: options.publicUrl ?? DEFAULT_NOTIFICATION_OPTIONS.publicUrl,
      onError: (error) => app.log.error(error, 'Notification error'),
    },
  });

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
      await api.register(runRoutes, { services });
      await api.register(pipelineRoutes, { services });
      await api.register(switchRoutes, { services });
      await api.register(incidentRoutes, { services });
      await api.register(undoRoutes, { services });
      await api.register(executionRoutes, { services });
      await api.register(auditRoutes, { services });
    },
    { prefix: '/api' },
  );

  // The agents' gateway (ADR 0005): the same services, offered as MCP tools.
  app.register(mcpRoutes, { services, mcp: options.mcp ?? DEFAULT_MCP_OPTIONS });

  if (consoleDir && existsSync(consoleDir)) {
    app.register(fastifyStatic, { root: consoleDir });
  }

  const mailWatcher = options.mail
    ? new ImapMailWatcher(
        options.mail.imap,
        // Replies to approval notifications first; everything else is customer mail.
        async (message) => (await services.approvals.handleReply(message)) || (await services.messages.receive(message)) !== null,
        { pollMs: options.mail.pollMs, onError: (error) => app.log.error(error, 'Mail watcher error') },
      )
    : null;

  const pullRequestWatcher = options.github
    ? new PullRequestWatcher(options.github.api, services.pullRequests, {
        pollMs: options.github.pollMs,
        onError: (error) => app.log.error(error, 'Pull request watcher error'),
      })
    : null;

  if (runBackgroundJobs) {
    app.addHook('onReady', async () => {
      services.execution.start();
      await services.runs.resume();
      services.pipeline.start();
      services.breakers.start();
      services.audit.startAnchoring();
      mailWatcher?.start();
      pullRequestWatcher?.start();
    });
    app.addHook('onClose', async () => {
      await mailWatcher?.stop();
      await pullRequestWatcher?.stop();
      await services.pipeline.stop();
      await services.breakers.stop();
      // Before the executor: a stopping agent may still propose its last action.
      await services.runs.stop();
      await services.execution.stop();
      // After the executor, so its last audit entries are anchored too.
      await services.audit.stopAnchoring();
    });
  }

  return app;
}
