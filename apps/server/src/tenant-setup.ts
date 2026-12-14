import { GithubApi, GitWorkspace, type ConnectorCatalog, type N8nConnector, type N8nSettings } from '@trimtab/connectors';
import type { Pipeline } from '@trimtab/pipeline';
import { apiKeyOf, loadPipeline, pipelineFrom, runtimeCommandOf, type Config } from './config.ts';
import { connectorsFrom } from './connectors.ts';
import type { ImapSettings } from './mail/imap-watcher.ts';
import { SmtpMailer, type Mailer } from './mail/mailer.ts';
import { loadN8nSettings, parseN8nSettings } from './n8n-config.ts';
import { AGENT_RUNTIMES, RUNTIME_NAMES, type AgentRuntime, type RuntimeAccess } from '@trimtab/core';
import type { AgentLauncher } from './runner/agent-launcher.ts';
import { ClaudeCodeLauncher, type LauncherSettings } from './runner/claude-code-launcher.ts';
import { CodexLauncher } from './runner/codex-launcher.ts';
import { GeminiLauncher } from './runner/gemini-launcher.ts';
import { loadRoles } from './runner/roles.ts';
import type { RunnerOptions, SetupArea } from './services/index.ts';
import { NOTHING_STORED, type TenantDocuments } from './settings/stored.ts';

/** What a tenant works with besides its data (ADR 0023): connectors, mail, agents and pipeline. */
export interface TenantSetup {
  catalog: ConnectorCatalog;
  mailer: Mailer | null;
  runner: Omit<RunnerOptions, 'onError'>;
  pipeline: Pipeline | null;
  mail?: { imap: ImapSettings; pollMs: number; opensCases: boolean };
  github?: {
    api: GithubApi;
    pollMs: number;
    repos?: readonly string[];
    syncIssues?: boolean;
    issueLabels?: readonly string[];
  };
  /** Sends callbacks to the workflows that wait for their actions (ADR 0024); null without n8n. */
  callbacks: N8nConnector | null;
  /** What is on and off besides the connectors, for the console's setup page. */
  areas: SetupArea[];
  /** One line each on what is real and what is off, for the server's log. */
  summary: string[];
  /** Releases the connections the setup holds. */
  close(): void;
}

const LAUNCHERS: Record<AgentRuntime, (settings: LauncherSettings, env: NodeJS.ProcessEnv) => AgentLauncher> = {
  'claude-code': (settings, env) => new ClaudeCodeLauncher(settings, env),
  codex: (settings, env) => new CodexLauncher(settings, env),
  gemini: (settings, env) => new GeminiLauncher(settings, env),
};

/** A launcher for every runtime the configuration names (ADR 0028). */
function launchersFrom(runner: Config['runner'], env: NodeJS.ProcessEnv, allowHostAuth: boolean): AgentLauncher[] {
  if (!runner) return [];
  return AGENT_RUNTIMES.flatMap((runtime) => {
    const program = runner.runtimes[runtime];
    if (!program) return [];
    const isolated = runner.sandbox.required;
    return [LAUNCHERS[runtime]({
      ...program, maxBudgetUsd: runner.maxBudgetUsd, allowHostAuth: !isolated && allowHostAuth,
      isolatedGateway: isolated && !!runner.sandbox.modelUrl && runner.sandbox.network !== 'none',
    }, env)];
  });
}

const ACCESS_NAMES: Record<RuntimeAccess, string> = {
  'api-key': 'API key', login: "the server account's login", cloud: 'cloud credentials', gateway: 'the isolated model proxy',
};

function area(name: string, on: boolean, detail: string, settings: string[]): SetupArea {
  return { name, state: on ? 'on' : 'off', detail, settings };
}

/** What the configuration switched on besides the connectors, area by area, with the settings that change each. */
function areasOf(
  config: Config,
  built: { n8n: N8nSettings | null; n8nFrom: string; mailer: boolean; pipeline: Pipeline | null; pipelineFrom: string; launchers: AgentLauncher[] },
): SetupArea[] {
  const { runner, github, imap } = config;
  // Each runtime set up here, and how it authenticates (ADR 0032).
  const runtimes = built.launchers.map(({ runtime, access }) =>
    access ? `${RUNTIME_NAMES[runtime]} with ${ACCESS_NAMES[access]}`
      : runner?.sandbox.required ? `${RUNTIME_NAMES[runtime]} unavailable with the isolated model proxy`
      : `${RUNTIME_NAMES[runtime]} without an API key (can't run)`,
  );
  const agentsMail = config.simulateMail ? "agents' mail stays simulated (TRIMTAB_SIMULATE_MAIL)" : "agents' mail is sent";
  let pipelineDetail = 'Off (TRIMTAB_PIPELINE=off): nothing starts agents when things happen on cases';
  if (built.pipeline) {
    pipelineDetail = runner
      ? `${built.pipeline.version}, ${built.pipeline.rules.length} rules, from ${built.pipelineFrom}`
      : 'Off: it needs agent runs (TRIMTAB_RUNNER)';
  }
  return [
    area(
      'Outgoing mail',
      built.mailer,
      built.mailer ? `From ${config.mailFrom?.address}: approvers are notified, ${agentsMail}` : "No SMTP server: approvers get no notifications and agents' mail is simulated",
      ['TRIMTAB_SMTP_HOST', 'TRIMTAB_SMTP_PORT', 'TRIMTAB_SMTP_USER', 'TRIMTAB_SMTP_PASSWORD', 'TRIMTAB_MAIL_FROM', 'TRIMTAB_SIMULATE_MAIL'],
    ),
    area(
      'Inbound mail',
      imap !== null,
      imap
        ? `${imap.user} on ${imap.host}, checked every ${config.mailPollSeconds} s; ${config.mailOpensCases ? 'new mail opens cases' : 'approval replies only'}`
        : 'No mailbox: mail opens no cases, and approvers decide in the console only',
      ['TRIMTAB_IMAP_HOST', 'TRIMTAB_IMAP_USER', 'TRIMTAB_IMAP_PASSWORD', 'TRIMTAB_IMAP_MAILBOX', 'TRIMTAB_MAIL_CASES'],
    ),
    area(
      'GitHub',
      github !== null,
      github
        ? `${github.repos.join(', ')}; pull requests${github.syncIssues ? ` and issues${github.issueLabels.length > 0 ? ` (${github.issueLabels.join(', ')})` : ''}` : ''} checked every ${github.pollSeconds} s`
        : 'No token: pushes and pull requests are simulated',
      ['TRIMTAB_GITHUB_TOKEN', 'TRIMTAB_GITHUB_REPOS', 'TRIMTAB_GITHUB_ISSUES', 'TRIMTAB_GITHUB_ISSUE_LABELS', 'TRIMTAB_WORKSPACE_DIR'],
    ),
    area(
      'n8n',
      built.n8n !== null,
      built.n8n ? `${built.n8n.types.length} action types through ${built.n8n.baseUrl}, from ${built.n8nFrom}` : 'No workflows set: no action types run through n8n',
      ['TRIMTAB_N8N_FILE'],
    ),
    area(
      'Agent runs',
      runner !== null,
      runner
        ? `${runtimes.join('; ')}. ${runner.concurrency} at a time, at most ${runner.timeoutMinutes} min${runner.maxBudgetUsd === null ? '' : ` and ${runner.maxBudgetUsd} USD`} each${runner.sandbox.enabled ? `; container sandbox on (${runner.sandbox.image})` : ''}`
        : 'Trimtab starts no agents; agents connect with their own tokens',
      ['TRIMTAB_RUNNER', 'TRIMTAB_RUN_CONCURRENCY', 'TRIMTAB_RUN_TIMEOUT_MINUTES', 'TRIMTAB_RUN_MAX_USD', 'TRIMTAB_ROLES_DIR', 'TRIMTAB_SANDBOX_ENABLED', 'TRIMTAB_SANDBOX_IMAGE'],
    ),
    area('Pipeline', built.pipeline !== null && runner !== null, pipelineDetail, ['TRIMTAB_PIPELINE', 'TRIMTAB_PIPELINE_FILE']),
  ];
}

/** The n8n action types: as set in the console, or from the file `TRIMTAB_N8N_FILE` names; none if disabled or unset. */
async function n8nOf(config: Config, env: NodeJS.ProcessEnv, documents: TenantDocuments): Promise<N8nSettings | null> {
  if (!config.n8nEnabled) return null;
  if (documents.n8n) return parseN8nSettings(documents.n8n, 'The n8n workflows set in the console', env, config.n8nSecrets);
  return config.n8nFile ? loadN8nSettings(config.n8nFile, env, config.n8nSecrets) : null;
}

/** The pipeline, if it is on: as set in the console, or from its file. */
async function pipelineOf(config: Config, roles: Iterable<string>, documents: TenantDocuments): Promise<Pipeline | null> {
  if (!config.pipelineFile) return null;
  if (documents.pipeline) return pipelineFrom(documents.pipeline, 'The pipeline set in the console', roles);
  return loadPipeline(config.pipelineFile, roles);
}

export interface SetUpTenantOptions {
  /** Whether launchers may fall back to the server host's own LLM login/cloud auth (default: true). */
  allowHostAuth?: boolean;
}

/**
 * Builds a tenant's setup from its configuration: the default tenant's environment, or a tenant's
 * file, with what was set in the console over either (ADR 0031). `env` resolves `${VARIABLE}` references.
 */
export async function setUpTenant(
  config: Config,
  env: NodeJS.ProcessEnv = process.env,
  documents: TenantDocuments = NOTHING_STORED.documents,
  options: SetUpTenantOptions = {},
): Promise<TenantSetup> {
  const n8n = await n8nOf(config, env, documents);
  const connectors = connectorsFrom(config, n8n);
  const roles = await loadRoles(config.rolesDir, documents.roles);
  const pipeline = await pipelineOf(config, roles.keys(), documents);
  const mailer = config.smtp && config.mailFrom ? new SmtpMailer(config.smtp, config.mailFrom) : null;
  const runner = config.runner;
  const launchers = launchersFrom(runner, env, options.allowHostAuth !== false);
  const areas = areasOf(config, {
    launchers,
    n8n,
    n8nFrom: documents.n8n ? 'the console' : (config.n8nFile ?? ''),
    mailer: mailer !== null,
    pipeline,
    pipelineFrom: documents.pipeline ? 'the console' : (config.pipelineFile ?? ''),
  });
  // Host CLI discovery and provider keys must stay outside the isolated runtime path.
  const modelSources = runner?.sandbox.required ? {} : Object.fromEntries(
    AGENT_RUNTIMES.map((runtime) => [
      runtime,
      {
        ...runtimeCommandOf(runtime, env),
        apiKey: runner?.runtimes[runtime]?.apiKey ?? apiKeyOf(runtime, env),
      },
    ]),
  );
  return {
    catalog: connectors.catalog,
    mailer,
    runner: {
      launchers,
      modelSources,
      roles,
      workspace: config.github ? new GitWorkspace(config.github) : null,
      repos: config.github?.repos ?? [],
      runsDir: config.runsDir,
      mcpUrl: runner?.sandbox.required ? `http://trimtab-gateway:${config.port}/mcp` : config.runnerMcpUrl,
      timeoutMinutes: runner?.timeoutMinutes ?? 30,
      concurrency: runner?.concurrency ?? 1,
      sandbox: runner?.sandbox ?? null,
    },
    pipeline,
    mail: config.imap ? { imap: config.imap, pollMs: config.mailPollSeconds * 1000, opensCases: config.mailOpensCases } : undefined,
    github: config.github
      ? {
          api: new GithubApi({ token: config.github.token, baseUrl: config.github.apiUrl }),
          pollMs: config.github.pollSeconds * 1000,
          repos: config.github.repos,
          syncIssues: config.github.syncIssues,
          issueLabels: config.github.issueLabels,
        }
      : undefined,
    callbacks: connectors.n8n,
    areas,
    summary: [
      connectors.real.length > 0 ? `Carried out for real: ${connectors.real.join(', ')}; everything else is simulated` : 'All connectors are simulated (outbox)',
      ...areas.map((entry) => `${entry.name}: ${entry.detail}`),
    ],
    close: () => {
      connectors.close();
      mailer?.close();
    },
  };
}
