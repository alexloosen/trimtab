import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePipeline, unknownRoles, type Pipeline } from '@trimtab/pipeline';
import { AGENT_RUNTIMES, DEFAULT_TENANT_ID, isActionType, isAgentRuntime, RUNTIME_API_KEYS, type AgentRuntime } from '@trimtab/core';
import { parsePolicy, type Policy } from '@trimtab/policy';
import type { GithubConnectorSettings, SmtpSettings } from '@trimtab/connectors';
import type { ImapSettings } from './mail/imap-watcher.ts';
import { parseMergeProtection, type MergeProtection } from './services/merge-protection.ts';
import type { PolicyFileStatus } from './services/policy-service.ts';

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

/**
 * Installation-wide settings (same for every tenant, always from the environment).
 * Loaded before the database is reached so tenant settings stored in Postgres never crash startup.
 */
export interface InstallationConfig {
  databaseUrl: string;
  host: string;
  port: number;
  /** Where the built console is; served at / if it exists. */
  consoleDir: string;
  /** Send the session cookie only over HTTPS. Must be on whenever the server is reachable beyond localhost. */
  secureCookies: boolean;
  sessionHours: number;
  /** Where audit anchors are appended. Should live on a different disk or share than the database. */
  anchorFile: string;
  anchorMinutes: number;
  /** Where the one-time setup code for the first admin is written while nobody can log in (ADR 0030). */
  setupCodeFile: string;
  /** Where the key for secrets set in the console is kept if TRIMTAB_SECRET_KEY is not set (ADR 0031). */
  secretKeyFile: string;
  /** A provisioned service must never create a new key if the original goes missing. */
  requireSettingsKey: boolean;
  /** Where people reach the console, for links in notification mails. */
  publicUrl: string;
  /** Where tenants' configuration files live: `<tenantsDir>/<tenant>.yaml`. */
  tenantsDir: string;
  /** The MCP endpoint as agent processes on this host reach it. */
  runnerMcpUrl: string;
}

export interface Config extends InstallationConfig {
  protectedMerges: Map<string, MergeProtection>;
  requiredRealActions: string[];
  policyFile: string;
  /** The mailbox customer mail arrives in; null leaves inbound mail off. */
  imap: ImapSettings | null;
  mailPollSeconds: number;
  /** Whether mail that isn't an approval reply opens or joins a case (TRIMTAB_MAIL_CASES=off: approvals only). */
  mailOpensCases: boolean;
  /** Outgoing mail (agents' mail.send and Trimtab's notifications); null: none is sent. */
  smtp: SmtpSettings | null;
  /** Keep agents' mail simulated in the outbox although SMTP is configured (notifications still go out). */
  simulateMail: boolean;
  /** Sender of outgoing mail, e.g. "Support <support@example.com>". */
  mailFrom: { address: string; name?: string } | null;
  /** IMAP folder for mail.draft (needs inbound mail configured). */
  draftsMailbox: string;
  /**
   * Starting agents (TRIMTAB_RUNNER): the runtimes this server has, each with its command (ADR 0028);
   * null: Trimtab starts no agents.
   */
  runner: {
    /** Each with its API key (ADR 0032): Trimtab's setting, or the variable the runtime itself reads; null for none. */
    runtimes: Partial<Record<AgentRuntime, { command: string; commandArgs: string[]; apiKey: string | null }>>;
    maxBudgetUsd: number | null;
    timeoutMinutes: number;
    concurrency: number;
    /** Optional Docker container sandbox defaults (ADR 0036). */
    sandbox: {
      required?: boolean;
      modelUrl?: string;
      enabled: boolean;
      dockerCommand: string;
      image: string;
      cpus: number;
      memory: string;
      pidsLimit: number;
      network: string | null;
      mcpHostAlias: string;
    };
  } | null;
  /** The pipeline that starts runs when things happen on cases; null if TRIMTAB_PIPELINE=off. Needs the runner. */
  pipelineFile: string | null;
  /** Role definitions, `<rolesDir>/<agent>.md`. */
  rolesDir: string;
  /** Working directories of runs; removed when a run ends. */
  runsDir: string;
  /** GitHub: git.push, pull requests and optional issue sync; null leaves them simulated. */
  github: (GithubConnectorSettings & { pollSeconds: number; syncIssues: boolean; issueLabels: string[] }) | null;
  /** Whether n8n workflows are active; false keeps them disabled even if a file or document exists. */
  n8nEnabled: boolean;
  /** The action types n8n workflows carry out (ADR 0024); null: no n8n file. */
  n8nFile: string | null;
  /** Direct encrypted secrets for n8n set in the console, avoiding `${VAR}` indirection. */
  n8nSecrets: { secret: string | null; token: string | null };
  /** Dedicated read-only public API credential, independent of the webhook connector. */
  n8nDiscovery: { url: string; apiKey: string } | null;
  /** Opt-in allowing an admin to activate policies directly even when multiple active admins exist. */
  policyDirectActivate: boolean;
  /** Optional Slack & Microsoft Teams interactive approval configuration (Phase 9.2). */
  chat: {
    slack: { webhookUrl: string | null; signingSecret: string | null };
    teams: { webhookUrl: string | null; signingSecret: string | null };
  };
  /** Observe-only Shadow Mode for onboarding existing workflows without blocking traffic (Phase 9.3). */
  shadowMode: {
    enabled: boolean;
    /** Optional action-type glob patterns; empty means all non-governance action types. */
    match: string[];
  };
}

/** A setting that is "on" (the default) or "off". */
function onOff(name: string, value: string | undefined, fallback: 'on' | 'off' = 'on'): boolean {
  const setting = value === undefined || value === '' ? fallback : value;
  if (setting !== 'on' && setting !== 'off') throw new Error(`${name} must be "on" or "off", got "${setting}"`);
  return setting === 'on';
}

/** A setting that is "true" or "false" when present. */
function boolFlag(name: string, value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === '') return fallback;
  if (value !== 'true' && value !== 'false') throw new Error(`${name} must be "true" or "false", got "${value}"`);
  return value === 'true';
}

function pipelineFileFrom(env: NodeJS.ProcessEnv): string | null {
  if (!onOff('TRIMTAB_PIPELINE', env.TRIMTAB_PIPELINE)) return null;
  return env.TRIMTAB_PIPELINE_FILE ?? `${REPO_ROOT}pipelines/customer-request.yaml`;
}

/** The variables naming each runtime's program, and the program by default. */
const RUNTIME_COMMANDS: Record<AgentRuntime, { variable: string; command: string }> = {
  'claude-code': { variable: 'TRIMTAB_CLAUDE_COMMAND', command: 'claude' },
  codex: { variable: 'TRIMTAB_CODEX_COMMAND', command: 'codex' },
  gemini: { variable: 'TRIMTAB_GEMINI_COMMAND', command: 'gemini' },
};

/** The variable each runtime reads its key from itself, still taken from the environment for compatibility. */
export const RUNTIME_KEY_FALLBACKS: Record<AgentRuntime, readonly string[]> = {
  'claude-code': ['ANTHROPIC_API_KEY'],
  codex: ['CODEX_API_KEY', 'OPENAI_API_KEY'],
  gemini: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
};

export function runtimeCommandOf(runtime: AgentRuntime, env: NodeJS.ProcessEnv): { command: string; commandArgs: string[] } {
  const { variable, command } = RUNTIME_COMMANDS[runtime];
  return {
    command: env[variable] ?? command,
    // Arguments before the program's own, e.g. a script when the command is node (the drill's scripted agent).
    commandArgs: (env[`${variable}_ARGS`] ?? '').split(' ').filter(Boolean),
  };
}

export function apiKeyOf(runtime: AgentRuntime, env: NodeJS.ProcessEnv): string | null {
  for (const name of [RUNTIME_API_KEYS[runtime].setting, ...RUNTIME_KEY_FALLBACKS[runtime]]) {
    const value = env[name]?.trim();
    if (value) return value;
  }
  return null;
}

function runnerFrom(env: NodeJS.ProcessEnv): Config['runner'] {
  const setting = env.TRIMTAB_RUNNER ?? 'off';
  if (setting === 'off') return null;
  const names = setting.split(',').map((name) => name.trim()).filter(Boolean);
  const unknown = names.filter((name) => !isAgentRuntime(name));
  if (names.length === 0 || unknown.length > 0) {
    throw new Error(`TRIMTAB_RUNNER must be "off" or a comma-separated list of ${AGENT_RUNTIMES.join(', ')}, got "${setting}"`);
  }
  const required = onOff('TRIMTAB_REQUIRE_ISOLATION', env.TRIMTAB_REQUIRE_ISOLATION, 'off');
  const runtimes: NonNullable<Config['runner']>['runtimes'] = {};
  for (const name of names.filter(isAgentRuntime)) {
    runtimes[name] = {
      ...runtimeCommandOf(name, env),
      apiKey: required ? null : apiKeyOf(name, env),
    };
  }
  const modelUrl = required ? env.TRIMTAB_ISOLATED_MODEL_URL?.trim() : undefined;
  if (modelUrl && (!/^https?:\/\/trimtab-model(?::\d+)?\/?$/.test(modelUrl) || !URL.canParse(modelUrl))) {
    throw new Error('TRIMTAB_ISOLATED_MODEL_URL must be an HTTP(S) origin on trimtab-model');
  }
  const image = required ? env.TRIMTAB_ISOLATED_IMAGE?.trim() : env.TRIMTAB_SANDBOX_IMAGE?.trim();
  if (required && !/^[a-z0-9][a-z0-9._:/-]*@sha256:[0-9a-f]{64}$/.test(image ?? '')) {
    throw new Error('TRIMTAB_ISOLATED_IMAGE must specify an approved image by sha256 digest');
  }
  const network = required ? env.TRIMTAB_ISOLATED_NETWORK?.trim() || 'none' : env.TRIMTAB_SANDBOX_NETWORK?.trim() || null;
  if (required && (!network || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(network) || ['host', 'bridge', 'default'].includes(network))) {
    throw new Error('TRIMTAB_ISOLATED_NETWORK must name a dedicated internal Docker network or none');
  }
  const memory = (env.TRIMTAB_SANDBOX_MEMORY ?? '2g').trim();
  if (!/^\d+[kmgKMG]?$/.test(memory)) {
    throw new Error(`TRIMTAB_SANDBOX_MEMORY must be a Docker memory limit (e.g. "2g", "512m"), got "${memory}"`);
  }
  return {
    runtimes,
    maxBudgetUsd: env.TRIMTAB_RUN_MAX_USD === 'none' ? null : positiveNumber('TRIMTAB_RUN_MAX_USD', env.TRIMTAB_RUN_MAX_USD, 5),
    timeoutMinutes: positiveNumber('TRIMTAB_RUN_TIMEOUT_MINUTES', env.TRIMTAB_RUN_TIMEOUT_MINUTES, 30),
    concurrency: Math.floor(positiveNumber('TRIMTAB_RUN_CONCURRENCY', env.TRIMTAB_RUN_CONCURRENCY, 2)),
    sandbox: {
      ...(required ? { required } : {}),
      ...(modelUrl ? { modelUrl: new URL(modelUrl).origin } : {}),
      enabled: required || onOff('TRIMTAB_SANDBOX_ENABLED', env.TRIMTAB_SANDBOX_ENABLED, 'off'),
      dockerCommand: (env.TRIMTAB_SANDBOX_DOCKER ?? 'docker').trim() || 'docker',
      image: image || 'node:24-bookworm-slim',
      cpus: positiveNumber('TRIMTAB_SANDBOX_CPUS', env.TRIMTAB_SANDBOX_CPUS, 2),
      memory,
      pidsLimit: Math.floor(positiveNumber('TRIMTAB_SANDBOX_PIDS', env.TRIMTAB_SANDBOX_PIDS, 256)),
      network,
      mcpHostAlias: required ? 'trimtab-gateway' : (env.TRIMTAB_SANDBOX_MCP_HOST ?? 'host.docker.internal').trim() || 'host.docker.internal',
    },
  };
}

function githubFrom(env: NodeJS.ProcessEnv): Config['github'] {
  if (!onOff('TRIMTAB_GITHUB_ENABLED', env.TRIMTAB_GITHUB_ENABLED)) return null;
  if (!env.TRIMTAB_GITHUB_TOKEN) return null;
  const repos = (env.TRIMTAB_GITHUB_REPOS ?? '').split(',').map((repo) => repo.trim()).filter(Boolean);
  if (repos.length === 0) throw new Error('TRIMTAB_GITHUB_TOKEN is set, so TRIMTAB_GITHUB_REPOS must name the repositories (owner/name, comma-separated)');
  const invalid = repos.filter((repo) => !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo));
  if (invalid.length > 0) throw new Error(`TRIMTAB_GITHUB_REPOS must be owner/name, got ${invalid.join(', ')}`);
  const issueLabels = (env.TRIMTAB_GITHUB_ISSUE_LABELS ?? '')
    .split(',')
    .map((label) => label.trim())
    .filter(Boolean);
  return {
    token: env.TRIMTAB_GITHUB_TOKEN,
    repos,
    workspaceDir: env.TRIMTAB_WORKSPACE_DIR ?? `${REPO_ROOT}data/workspaces`,
    apiUrl: (env.TRIMTAB_GITHUB_API_URL ?? 'https://api.github.com').replace(/\/$/, ''),
    gitUrl: (env.TRIMTAB_GITHUB_GIT_URL ?? 'https://github.com').replace(/\/$/, ''),
    pollSeconds: positiveNumber('TRIMTAB_GITHUB_POLL_SECONDS', env.TRIMTAB_GITHUB_POLL_SECONDS, 60),
    syncIssues: onOff('TRIMTAB_GITHUB_ISSUES', env.TRIMTAB_GITHUB_ISSUES, 'off'),
    issueLabels,
  };
}

function smtpFrom(env: NodeJS.ProcessEnv): SmtpSettings | null {
  if (!onOff('TRIMTAB_SMTP_ENABLED', env.TRIMTAB_SMTP_ENABLED)) return null;
  if (!env.TRIMTAB_SMTP_HOST) return null;
  // Port 465 speaks TLS from the first byte; a plain connection there only times out, so it
  // implies TLS unless TRIMTAB_SMTP_SECURE says otherwise.
  const secure = boolFlag('TRIMTAB_SMTP_SECURE', env.TRIMTAB_SMTP_SECURE, env.TRIMTAB_SMTP_PORT === '465');
  return {
    host: env.TRIMTAB_SMTP_HOST,
    port: positiveNumber('TRIMTAB_SMTP_PORT', env.TRIMTAB_SMTP_PORT, secure ? 465 : 587),
    secure,
    user: env.TRIMTAB_SMTP_USER || undefined,
    password: env.TRIMTAB_SMTP_PASSWORD || undefined,
  };
}

/** `Support <support@example.com>` or `support@example.com`. */
export function parseAddress(value: string | undefined): { address: string; name?: string } | null {
  if (!value) return null;
  const match = /^\s*(.*?)\s*<([^<>\s]+@[^<>\s]+)>\s*$/.exec(value);
  if (match) return match[1] ? { name: match[1], address: match[2]! } : { address: match[2]! };
  if (/^[^@\s]+@[^@\s]+$/.test(value.trim())) return { address: value.trim() };
  throw new Error(`TRIMTAB_MAIL_FROM must be an address like "Support <support@example.com>", got "${value}"`);
}

function imapFrom(env: NodeJS.ProcessEnv): ImapSettings | null {
  if (!onOff('TRIMTAB_IMAP_ENABLED', env.TRIMTAB_IMAP_ENABLED)) return null;
  if (!env.TRIMTAB_IMAP_HOST) return null;
  const missing = ['TRIMTAB_IMAP_USER', 'TRIMTAB_IMAP_PASSWORD'].filter((name) => !env[name]);
  if (missing.length > 0) throw new Error(`TRIMTAB_IMAP_HOST is set, so ${missing.join(' and ')} must be set too`);
  const secure = boolFlag('TRIMTAB_IMAP_SECURE', env.TRIMTAB_IMAP_SECURE, true);
  return {
    host: env.TRIMTAB_IMAP_HOST,
    port: positiveNumber('TRIMTAB_IMAP_PORT', env.TRIMTAB_IMAP_PORT, secure ? 993 : 143),
    secure,
    user: env.TRIMTAB_IMAP_USER!,
    password: env.TRIMTAB_IMAP_PASSWORD!,
    mailbox: env.TRIMTAB_IMAP_MAILBOX ?? 'INBOX',
  };
}

function positiveNumber(name: string, value: string | undefined, fallback: number): number {
  if (value === undefined || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${name} must be a positive number, got "${value}"`);
  return parsed;
}

/** Loads only the installation-wide settings from the environment, without validating any tenant settings. */
export function loadInstallationConfig(env: NodeJS.ProcessEnv = process.env): InstallationConfig {
  const port = positiveNumber('PORT', env.PORT, 4100);
  if (!Number.isInteger(port) || port > 65535) throw new Error(`PORT must be a port number, got "${env.PORT}"`);
  if (env.TRIMTAB_OPERATOR) {
    throw new Error('TRIMTAB_OPERATOR is no longer used: people log in now. Remove it and create users with "trimtab user add".');
  }
  return {
    databaseUrl: env.DATABASE_URL ?? 'postgres://trimtab:trimtab@localhost:5432/trimtab',
    host: env.HOST ?? '127.0.0.1',
    port,
    consoleDir: env.TRIMTAB_CONSOLE_DIR ? resolve(env.TRIMTAB_CONSOLE_DIR) : `${REPO_ROOT}apps/console/dist`,
    secureCookies: boolFlag('TRIMTAB_SECURE_COOKIES', env.TRIMTAB_SECURE_COOKIES, false),
    sessionHours: positiveNumber('TRIMTAB_SESSION_HOURS', env.TRIMTAB_SESSION_HOURS, 12),
    anchorFile: env.TRIMTAB_ANCHOR_FILE ?? `${REPO_ROOT}data/audit-anchors.jsonl`,
    anchorMinutes: positiveNumber('TRIMTAB_ANCHOR_MINUTES', env.TRIMTAB_ANCHOR_MINUTES, 15),
    setupCodeFile: env.TRIMTAB_SETUP_CODE_FILE ?? `${REPO_ROOT}data/setup-code.txt`,
    secretKeyFile: env.TRIMTAB_SECRET_KEY_FILE ?? `${REPO_ROOT}data/secret.key`,
    requireSettingsKey: onOff('TRIMTAB_REQUIRE_SETTINGS_KEY', env.TRIMTAB_REQUIRE_SETTINGS_KEY, 'off'),
    publicUrl: env.TRIMTAB_PUBLIC_URL ?? `http://127.0.0.1:${port}`,
    tenantsDir: env.TRIMTAB_TENANTS_DIR ?? 'tenants',
    // Agents run on this host: a server listening on all interfaces is still reached locally.
    runnerMcpUrl: `http://${['0.0.0.0', '::'].includes(env.HOST ?? '') ? '127.0.0.1' : (env.HOST ?? '127.0.0.1')}:${port}/mcp`,
  };
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const requiredRealActions = (env.TRIMTAB_REQUIRED_REAL_ACTIONS ?? '').split(',').map(value => value.trim()).filter(Boolean);
  if (requiredRealActions.some(type => !isActionType(type))) {
    throw new Error('TRIMTAB_REQUIRED_REAL_ACTIONS must contain comma-separated action types.');
  }
  return {
    ...loadInstallationConfig(env),
    requiredRealActions,
    policyFile: env.TRIMTAB_POLICY_FILE ?? `${REPO_ROOT}policies/default.yaml`,
    imap: imapFrom(env),
    mailPollSeconds: positiveNumber('TRIMTAB_MAIL_POLL_SECONDS', env.TRIMTAB_MAIL_POLL_SECONDS, 60),
    mailOpensCases: onOff('TRIMTAB_MAIL_CASES', env.TRIMTAB_MAIL_CASES),
    ...outgoingMail(env),
    github: githubFrom(env),
    protectedMerges: parseMergeProtection(env.TRIMTAB_PROTECTED_MERGES),
    runner: runnerFrom(env),
    pipelineFile: pipelineFileFrom(env),
    rolesDir: env.TRIMTAB_ROLES_DIR ?? `${REPO_ROOT}agents/roles`,
    runsDir: env.TRIMTAB_RUNS_DIR ?? `${REPO_ROOT}data/runs`,
    n8nEnabled: onOff('TRIMTAB_N8N_ENABLED', env.TRIMTAB_N8N_ENABLED),
    n8nFile: env.TRIMTAB_N8N_FILE || null,
    n8nDiscovery: env.TRIMTAB_N8N_DISCOVERY_URL?.trim() && env.TRIMTAB_N8N_DISCOVERY_API_KEY?.trim()
      ? { url: env.TRIMTAB_N8N_DISCOVERY_URL.trim(), apiKey: env.TRIMTAB_N8N_DISCOVERY_API_KEY.trim() } : null,
    n8nSecrets: {
      secret: env.TRIMTAB_N8N_SECRET?.trim() || null,
      token: env.TRIMTAB_N8N_TOKEN?.trim() || null,
    },
    policyDirectActivate: onOff('TRIMTAB_POLICY_DIRECT_ACTIVATE', env.TRIMTAB_POLICY_DIRECT_ACTIVATE, 'off'),
    chat: {
      slack: {
        webhookUrl: env.TRIMTAB_SLACK_WEBHOOK_URL?.trim() || null,
        signingSecret: env.TRIMTAB_SLACK_SIGNING_SECRET?.trim() || null,
      },
      teams: {
        webhookUrl: env.TRIMTAB_TEAMS_WEBHOOK_URL?.trim() || null,
        signingSecret: env.TRIMTAB_TEAMS_SIGNING_SECRET?.trim() || null,
      },
    },
    shadowMode: {
      enabled: onOff('TRIMTAB_SHADOW_MODE', env.TRIMTAB_SHADOW_MODE, 'off'),
      match: (env.TRIMTAB_SHADOW_MATCH ?? '')
        .split(',')
        .map((pattern) => pattern.trim())
        .filter(Boolean),
    },
  };
}

function outgoingMail(env: NodeJS.ProcessEnv): Pick<Config, 'smtp' | 'simulateMail' | 'mailFrom' | 'draftsMailbox'> {
  const smtp = smtpFrom(env);
  const mailFrom = parseAddress(env.TRIMTAB_MAIL_FROM);
  if (smtp && !mailFrom) throw new Error('TRIMTAB_SMTP_HOST is set, so TRIMTAB_MAIL_FROM must be set too');
  return {
    smtp,
    simulateMail: boolFlag('TRIMTAB_SIMULATE_MAIL', env.TRIMTAB_SIMULATE_MAIL, false),
    mailFrom,
    draftsMailbox: env.TRIMTAB_IMAP_DRAFTS_MAILBOX ?? 'Drafts',
  };
}

/**
 * Where a tenant's audit anchors go (ADR 0021): the configured file for the default tenant, and a
 * file beside it with the tenant's id for each other one, e.g. `audit-anchors.acme.jsonl`.
 */
export function anchorFileFor(anchorFile: string, tenantId: string): string {
  if (tenantId === DEFAULT_TENANT_ID) return anchorFile;
  const dot = anchorFile.lastIndexOf('.');
  const slash = Math.max(anchorFile.lastIndexOf('/'), anchorFile.lastIndexOf('\\'));
  return dot > slash ? `${anchorFile.slice(0, dot)}.${tenantId}${anchorFile.slice(dot)}` : `${anchorFile}.${tenantId}`;
}

export async function loadPolicy(file: string): Promise<Policy> {
  return parsePolicy(await readFile(file, 'utf8'));
}

/** How the policy file relates to the active policy, in one sentence for the log (ADR 0018). */
export function describePolicyFile(status: PolicyFileStatus, file: string): string {
  const active = `${status.version.version} (version ${status.version.seq})`;
  if (status.kind === 'activated') return `Activated the policy in ${file} as the first policy: ${active}.`;
  if (status.kind === 'current') return `Policy ${active}, the same as ${file}.`;
  return (
    `Policy ${active} is active; ${file} differs (${status.fileVersion}) and is not applied. ` +
    'The database decides which policy applies; to activate the file, run trimtab policy activate.'
  );
}

/** Loads a pipeline and checks that every agent it starts has a role definition. */
export async function loadPipeline(file: string, roles: Iterable<string>): Promise<Pipeline> {
  return pipelineFrom(await readFile(file, 'utf8'), file, roles);
}

/** A pipeline from text, e.g. as set in the console (ADR 0031); `where` names it in errors. */
export function pipelineFrom(source: string, where: string, roles: Iterable<string>): Pipeline {
  const pipeline = parsePipeline(source);
  const missing = unknownRoles(pipeline, roles);
  if (missing.length > 0) throw new Error(`${where} starts agents without a role definition: ${missing.join(', ')}`);
  return pipeline;
}
