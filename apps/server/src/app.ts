import { existsSync } from 'node:fs';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { ConnectorCatalog, GithubApi } from '@trimtab/connectors';
import type { Installation, Pool } from '@trimtab/db';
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
import { TenantServices } from './tenant-services.ts';
import {
  createServices,
  DEFAULT_ANCHORING_OPTIONS,
  DEFAULT_BREAKER_OPTIONS,
  DEFAULT_AUTH_OPTIONS,
  DEFAULT_EXECUTION_OPTIONS,
  DEFAULT_NOTIFICATION_OPTIONS,
  DEFAULT_PIPELINE_OPTIONS,
  DEFAULT_RUNNER_OPTIONS,
  MemoryAnchorSink,
  StoredPolicy,
  type RunnerOptions,
  type AnchorSink,
  type PolicySource,
  type ServiceOptions,
  type Services,
} from './services/index.ts';
import type { Mailer } from './mail/mailer.ts';

export interface AppOptions {
  /** The default tenant's pool (ADR 0021). */
  pool: Pool;
  /** Where the default tenant's policy comes from: in production the database (StoredPolicy, ADR 0018). */
  policy: PolicySource;
  /**
   * The installation, to serve its other tenants too (ADR 0022). Without it, only the default
   * tenant is served.
   */
  installation?: Installation;
  /** Where another tenant's audit anchors are kept; in memory if not given. */
  anchorsFor?: (tenantId: string) => AnchorSink;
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
  const logged = (what: string) => (error: unknown) => app.log.error(error, what);
  // What every tenant's services share; connectors, runner, pipeline and mail are the default tenant's.
  const common: Partial<ServiceOptions> = {
    auth: { sessionHours },
    execution: { ...DEFAULT_EXECUTION_OPTIONS, onError: logged('Executor error') },
    anchoring: { intervalMs: options.anchorIntervalMs ?? DEFAULT_ANCHORING_OPTIONS.intervalMs, onError: logged('Anchoring error') },
    breakers: { ...DEFAULT_BREAKER_OPTIONS, onError: logged('Breaker error') },
    trustRamp: { onError: logged('Trust ramp error') },
  };
  const services = createServices(pool, policy, {
    ...common,
    catalog,
    anchors,
    runner: { ...(options.runner ?? DEFAULT_RUNNER_OPTIONS), onError: logged('Runner error') },
    pipeline: { ...DEFAULT_PIPELINE_OPTIONS, pipeline: options.pipeline ?? null, onError: logged('Pipeline error') },
    notifications: {
      ...DEFAULT_NOTIFICATION_OPTIONS,
      mailer: options.mailer ?? null,
      publicUrl: options.publicUrl ?? DEFAULT_NOTIFICATION_OPTIONS.publicUrl,
      onError: logged('Notification error'),
    },
  });

  // Other tenants (ADR 0022): until they have a configuration of their own, everything they do is
  // simulated, and they start no agents and read no mail, so no tenant acts with another's credentials.
  const started: Services[] = [];
  const tenants = new TenantServices({
    default: services,
    installation: options.installation ?? null,
    factory: (tenantId, tenantPool) =>
      createServices(tenantPool, new StoredPolicy(tenantPool), {
        ...common,
        tenantId,
        anchors: options.anchorsFor?.(tenantId) ?? new MemoryAnchorSink(),
      }),
    onBuilt: (built) => {
      if (!runBackgroundJobs) return;
      built.execution.start();
      built.breakers.start();
      built.audit.startAnchoring();
      started.push(built);
    },
  });

  app.setErrorHandler(handleError);
  app.register(fastifyCookie);

  app.register(
    async (api) => {
      // Identifies agent or human first; each route then declares whom it accepts (see routes/auth.ts).
      api.addHook('onRequest', identifyCaller(tenants));
      await api.register(metaRoutes);
      await api.register(authRoutes, { tenants, secureCookies });
      await api.register(userRoutes);
      await api.register(agentRoutes);
      await api.register(caseRoutes);
      await api.register(actionRoutes);
      await api.register(runRoutes);
      await api.register(pipelineRoutes);
      await api.register(switchRoutes);
      await api.register(incidentRoutes);
      await api.register(undoRoutes);
      await api.register(executionRoutes);
      await api.register(auditRoutes);
    },
    { prefix: '/api' },
  );

  // The agents' gateway (ADR 0005): the same services, offered as MCP tools.
  app.register(mcpRoutes, { tenants, mcp: options.mcp ?? DEFAULT_MCP_OPTIONS });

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
      // The other tenants' executors, breakers and anchoring start as their services are built.
      await tenants.loadAll();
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
      for (const other of started) {
        await other.breakers.stop();
        await other.execution.stop();
        await other.audit.stopAnchoring();
      }
    });
  }

  return app;
}
