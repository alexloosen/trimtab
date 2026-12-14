import { existsSync } from 'node:fs';
import fastifyCookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import type { ConnectorCatalog, GithubApi } from '@trimtab/connectors';
import { DEFAULT_TENANT_ID } from '@trimtab/core';
import type { Installation, Pool } from '@trimtab/db';
import type { Pipeline } from '@trimtab/pipeline';
import Fastify, { type FastifyInstance } from 'fastify';
import type { Config } from './config.ts';
import { actionRoutes } from './routes/action-routes.ts';
import { agentRoutes } from './routes/agent-routes.ts';
import { auditRoutes } from './routes/audit-routes.ts';
import { identifyCaller } from './routes/auth.ts';
import type { ReleaseFeed } from './services/delivery-service.ts';
import type { IdentityGateway } from './services/identity-gateway.ts';
import type { ProjectRules } from './services/project-access.ts';
import { authRoutes } from './routes/auth-routes.ts';
import { caseRoutes } from './routes/case-routes.ts';
import { workflowRoutes } from './routes/workflow-routes.ts';
import { chatRoutes } from './routes/chat-routes.ts';
import { contextPackRoutes } from './routes/context-pack-routes.ts';
import { IssueWatcher } from './github/issue-watcher.ts';
import { PullRequestWatcher } from './github/pull-request-watcher.ts';
import { deliverMail } from './mail/deliver.ts';
import { ImapMailWatcher, type ImapSettings } from './mail/imap-watcher.ts';
import { DEFAULT_MCP_OPTIONS, type McpOptions } from './mcp/mcp-server.ts';
import { handleError } from './routes/errors.ts';
import { executionRoutes } from './routes/execution-routes.ts';
import { incidentRoutes } from './routes/incident-routes.ts';
import { mcpRoutes } from './routes/mcp-routes.ts';
import { metaRoutes } from './routes/meta-routes.ts';
import { pipelineRoutes } from './routes/pipeline-routes.ts';
import { reportRoutes } from './routes/report-routes.ts';
import { runRoutes } from './routes/run-routes.ts';
import { setupRoutes } from './routes/setup-routes.ts';
import { switchRoutes } from './routes/switch-routes.ts';
import { undoRoutes } from './routes/undo-routes.ts';
import { userRoutes } from './routes/user-routes.ts';
import { TenantServices } from './tenant-services.ts';
import {
  createServices,
  DEFAULT_ANCHORING_OPTIONS,
  DEFAULT_BREAKER_OPTIONS,
  DEFAULT_AUTH_OPTIONS,
  DEFAULT_CALLBACK_OPTIONS,
  DEFAULT_EXECUTION_OPTIONS,
  DEFAULT_NOTIFICATION_OPTIONS,
  DEFAULT_PIPELINE_OPTIONS,
  DEFAULT_RUNNER_OPTIONS,
  MemoryAnchorSink,
  StoredPolicy,
  type RunnerOptions,
  type AnchorSink,
  type CallbackSender,
  type ChatApprovalOptions,
  type SetupArea,
  type SettingsOptions,
  type PolicySource,
  type ServiceOptions,
  type Services,
} from './services/index.ts';
import type { Mailer } from './mail/mailer.ts';

/**
 * What a tenant works with besides its data (ADR 0023). Everything is optional: a tenant without it
 * simulates every action, starts no agents and reads no mail.
 */
export interface TenantOptions {
  /** The connectors that carry out actions; everything simulated by default. */
  catalog?: ConnectorCatalog;
  /** Sends notification mails to approvers; without it, nobody is notified and replies can't decide. */
  mailer?: Mailer | null;
  /** Starting agents on cases (ADR 0010); off if not given. */
  runner?: Omit<RunnerOptions, 'onError'>;
  /** Starts runs when things happen on cases (ADR 0012), while background jobs run; needs the runner. */
  pipeline?: Pipeline | null;
  /** Inbound mail: the mailbox to watch while background jobs run, and how often. Off if not given. */
  /** `opensCases: false`: the mailbox only takes replies to approval notifications. */
  mail?: { imap: ImapSettings; pollMs: number; opensCases: boolean };
  /** Pull requests (and optionally issues) watched while background jobs run. Off if not given. */
  github?: {
    api: GithubApi;
    pollMs: number;
    repos?: readonly string[];
    syncIssues?: boolean;
    issueLabels?: readonly string[];
  };
  /** Where audit anchors are kept; in memory if not given. */
  anchors?: AnchorSink;
  /** Calls back n8n workflows that wait for their actions (ADR 0024); off if not given. */
  callbacks?: CallbackSender | null;
  /** How the tenant's configuration set it up, for the setup page; nothing if not given. */
  areas?: SetupArea[];
  /** Configuration set in the console (ADR 0031): its key, its baseline and how to check it. */
  settings?: Omit<SettingsOptions, 'tenantId'>;
  /** Effective active tenant config for structured config views and dry-run connection checks. */
  config?: Config | null;
  /** Optional Slack & Teams approval webhooks/signing secrets (overrides config.chat in tests). */
  chat?: Partial<ChatApprovalOptions>;
  /** Optional observe-only Shadow Mode settings (overrides config.shadowMode in tests). */
  shadowMode?: { enabled: boolean; match: string[] };
  /** Releases connections held by this tenant's setup (e.g. SMTP transport) on reload or shutdown. */
  close?: () => void;
}

export interface AppOptions extends TenantOptions {
  /** The default tenant's pool (ADR 0021); the TenantOptions fields above are the default tenant's. */
  pool: Pool;
  /** Where the default tenant's policy comes from: in production the database (StoredPolicy, ADR 0018). */
  policy: PolicySource;
  /**
   * The installation, to serve its other tenants too (ADR 0022). Without it, only the default
   * tenant is served.
   */
  installation?: Installation;
  /** What another tenant works with, from its configuration (ADR 0023); nothing if not given. */
  tenantOptions?: (tenantId: string) => TenantOptions | undefined;
  /**
   * Asynchronously loads fresh TenantOptions from Postgres & files for any tenant (including the
   * default tenant). When provided, saving settings in the console live-reloads that tenant in place
   * without restarting the server, and newly added tenants pick up full settings support immediately.
   */
  loadTenantOptions?: (tenantId: string) => Promise<TenantOptions | undefined>;
  /**
   * Run the background jobs in this process: the executor loop, scheduled anchoring and the mail
   * watcher, all stopped when the app closes (anchoring once more on the way out). Off by default
   * so tests can drive execution and anchoring deterministically.
   */
  runBackgroundJobs?: boolean;
  /** Where people reach the console, for links in notification mails. */
  publicUrl?: string;
  anchorIntervalMs?: number;
  /** Send the session cookie only over HTTPS. */
  secureCookies?: boolean;
  sessionHours?: number;
  gateway?: IdentityGateway;
  projectAccess?: ReadonlyMap<string, ProjectRules>;
  releaseFeeds?: Map<string, ReleaseFeed>;
  /** Options of the MCP endpoint for agents at /mcp. */
  mcp?: McpOptions;
  /**
   * Called once the app is ready with the default tenant's services, e.g. to issue the setup code
   * for the first admin (ADR 0030).
   */
  onReady?: (defaultServices: Services) => Promise<void>;
  /** Serve the built console from here at /, if the directory exists. */
  consoleDir?: string;
  logger?: boolean;
}

/** A tenant's services together with the watchers that feed them. */
interface RunningTenant {
  tenantId: string;
  pool: Pool;
  policy: PolicySource;
  services: Services;
  mailWatcher: ImapMailWatcher | null;
  pullRequestWatcher: PullRequestWatcher | null;
  issueWatcher: IssueWatcher | null;
  close?: () => void;
}

async function startTenant({ services, mailWatcher, pullRequestWatcher, issueWatcher }: RunningTenant): Promise<void> {
  services.execution.start();
  await services.runs.resume();
  services.pipeline.start();
  services.breakers.start();
  services.audit.startAnchoring();
  services.callbacks.start();
  mailWatcher?.start();
  pullRequestWatcher?.start();
  issueWatcher?.start();
}

async function stopTenant({ services, mailWatcher, pullRequestWatcher, issueWatcher }: RunningTenant): Promise<void> {
  await mailWatcher?.stop();
  await pullRequestWatcher?.stop();
  await issueWatcher?.stop();
  await services.pipeline.stop();
  await services.breakers.stop();
  await services.callbacks.stop();
  // Before the executor: a stopping agent may still propose its last action.
  await services.runs.stop();
  await services.execution.stop();
  // After the executor, so its last audit entries are anchored too.
  await services.audit.stopAnchoring();
}

/** Wires every tenant's services to the HTTP adapter: the REST API under /api and, if built, the console at /. */
export function buildApp(options: AppOptions): FastifyInstance {
  const { pool, policy, runBackgroundJobs = false, secureCookies = false, consoleDir, logger = false } = options;
  const sessionHours = options.sessionHours ?? DEFAULT_AUTH_OPTIONS.sessionHours;
  const anchorIntervalMs = options.anchorIntervalMs ?? DEFAULT_ANCHORING_OPTIONS.intervalMs;
  const publicUrl = options.publicUrl ?? DEFAULT_NOTIFICATION_OPTIONS.publicUrl;
  // Reject unknown fields instead of silently dropping them (Fastify's default).
  const app = Fastify({ logger, ajv: { customOptions: { removeAdditional: false } } });
  const logged = (what: string) => (error: unknown) => app.log.error(error, what);

  const running = new Map<string, RunningTenant>();
  const reloads = new Map<string, Promise<Services>>();

  /** Rebuilds and swaps one tenant's services, connectors, and watchers in place without restarting the server. */
  async function reloadTenant(tenantId: string): Promise<Services> {
    if (!options.loadTenantOptions) throw new Error('Live reload is not enabled on this server');
    const inFlight = reloads.get(tenantId);
    if (inFlight) return inFlight;
    const task = (async () => {
      const previous = running.get(tenantId);
      const tenantPool = previous?.pool ?? (tenantId === DEFAULT_TENANT_ID ? pool : options.installation!.pool(tenantId));
      const tenantPolicy = previous?.policy ?? (tenantId === DEFAULT_TENANT_ID ? policy : new StoredPolicy(tenantPool));
      const fresh = (await options.loadTenantOptions!(tenantId)) ?? {};
      const next = buildTenant(tenantId, tenantPool, tenantPolicy, fresh);
      if (runBackgroundJobs && previous) await stopTenant(previous);
      previous?.close?.();
      running.set(tenantId, next);
      tenants.replace(tenantId, next.services);
      if (runBackgroundJobs) await startTenant(next);
      return next.services;
    })().finally(() => {
      reloads.delete(tenantId);
    });
    reloads.set(tenantId, task);
    return task;
  }

  /** One tenant's services and watchers, from what it works with. */
  function buildTenant(tenantId: string, tenantPool: Pool, tenantPolicy: PolicySource, tenant: TenantOptions): RunningTenant {
    const label = tenantId === DEFAULT_TENANT_ID ? '' : ` (${tenantId})`;
    const settingsOption = tenant.settings
      ? {
          ...tenant.settings,
          reload: tenant.settings.reload !== undefined ? tenant.settings.reload : options.loadTenantOptions ? () => reloadTenant(tenantId).then(() => undefined) : null,
        }
      : undefined;
    const services = createServices(tenantPool, tenantPolicy, {
      tenantId,
      auth: { sessionHours, gateway: options.gateway },
      projectRules: options.projectAccess?.get(tenantId),
      releaseFeed: options.releaseFeeds?.get(tenantId),
      execution: { ...DEFAULT_EXECUTION_OPTIONS, onError: logged(`Executor error${label}`) },
      anchoring: { intervalMs: anchorIntervalMs, onError: logged(`Anchoring error${label}`) },
      breakers: { ...DEFAULT_BREAKER_OPTIONS, onError: logged(`Breaker error${label}`) },
      trustRamp: { onError: logged(`Trust ramp error${label}`) },
      callbacks: { ...DEFAULT_CALLBACK_OPTIONS, sender: tenant.callbacks ?? null, onError: logged(`Callback error${label}`) },
      catalog: tenant.catalog,
      setup: tenant.areas ?? [],
      ...(settingsOption ? { settings: settingsOption } : {}),
      config: {
        config: tenant.config ?? null,
        publicUrl,
        anchorMinutes: Math.round(anchorIntervalMs / 60_000),
      },
      githubApi: tenant.github?.api ?? null,
      anchors: tenant.anchors ?? new MemoryAnchorSink(),
      runner: { ...(tenant.runner ?? DEFAULT_RUNNER_OPTIONS), onError: logged(`Runner error${label}`) },
      pipeline: { ...DEFAULT_PIPELINE_OPTIONS, pipeline: tenant.pipeline ?? null, onError: logged(`Pipeline error${label}`) },
      notifications: {
        ...DEFAULT_NOTIFICATION_OPTIONS,
        mailer: tenant.mailer ?? null,
        publicUrl,
        onError: logged(`Notification error${label}`),
      },
      ...(tenant.chat ? { chat: tenant.chat } : {}),
      ...(tenant.shadowMode ? { shadowMode: tenant.shadowMode } : {}),
    } satisfies Partial<ServiceOptions>);
    const mailWatcher = tenant.mail && !services.projects.restricted
      ? new ImapMailWatcher(tenant.mail.imap, deliverMail(services, tenant.mail.opensCases), {
          pollMs: tenant.mail.pollMs,
          onError: logged(`Mail watcher error${label}`),
        })
      : null;
    const pullRequestWatcher = tenant.github
      ? new PullRequestWatcher(tenant.github.api, services.pullRequests, {
          pollMs: tenant.github.pollMs,
          onError: logged(`Pull request watcher error${label}`),
        })
      : null;
    const issueWatcher =
      tenant.github?.syncIssues && (tenant.github.repos?.length ?? 0) > 0
        ? new IssueWatcher(tenant.github.api, services.cases, services.messages, {
            repos: tenant.github.repos!,
            labels: tenant.github.issueLabels ?? [],
            pollMs: tenant.github.pollMs,
            onError: logged(`Issue watcher error${label}`),
          })
        : null;
    return { tenantId, pool: tenantPool, policy: tenantPolicy, services, mailWatcher, pullRequestWatcher, issueWatcher, close: tenant.close };
  }

  const defaultTenant = buildTenant(DEFAULT_TENANT_ID, pool, policy, options);
  running.set(DEFAULT_TENANT_ID, defaultTenant);
  // Other tenants (ADR 0022) work with what their configuration gives them, and nothing of the
  // default tenant's, so no tenant acts with another's credentials (ADR 0023).
  const tenants = new TenantServices({
    default: defaultTenant.services,
    installation: options.installation ?? null,
    factory: async (tenantId, tenantPool) => {
      const tenantOpts = options.tenantOptions?.(tenantId) ?? (options.loadTenantOptions ? await options.loadTenantOptions(tenantId) : undefined) ?? {};
      const tenant = buildTenant(tenantId, tenantPool, new StoredPolicy(tenantPool), tenantOpts);
      running.set(tenantId, tenant);
      return tenant.services;
    },
    onBuilt: (built) => {
      const tenant = running.get(built.tenantId);
      if (runBackgroundJobs && tenant) startTenant(tenant).catch(logged(`Could not start the background jobs of ${built.tenantId}`));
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
      await api.register(workflowRoutes);
      await api.register(actionRoutes);
      await api.register(runRoutes);
      await api.register(setupRoutes, { tenants });
      await api.register(pipelineRoutes);
      await api.register(switchRoutes);
      await api.register(incidentRoutes);
      await api.register(undoRoutes);
      await api.register(executionRoutes);
      await api.register(auditRoutes);
      await api.register(reportRoutes);
      await api.register(contextPackRoutes);
      await api.register(chatRoutes, { tenants });
    },
    { prefix: '/api' },
  );

  // The agents' gateway (ADR 0005): the same services, offered as MCP tools.
  app.register(mcpRoutes, { tenants, mcp: options.mcp ?? DEFAULT_MCP_OPTIONS });

  if (consoleDir && existsSync(consoleDir)) {
    app.register(fastifyStatic, { root: consoleDir });
  }

  if (runBackgroundJobs) {
    app.addHook('onReady', async () => {
      await startTenant(running.get(DEFAULT_TENANT_ID)!);
      // The other tenants' jobs start as their services are built.
      await tenants.loadAll();
    });
    app.addHook('onClose', async () => {
      for (const tenant of running.values()) {
        await stopTenant(tenant);
        tenant.close?.();
      }
    });
  } else {
    app.addHook('onClose', async () => {
      for (const tenant of running.values()) tenant.close?.();
    });
  }

  const { onReady } = options;
  if (onReady) app.addHook('onReady', () => onReady(tenants.default));

  return app;
}
