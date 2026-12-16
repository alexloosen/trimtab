import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeAccess } from '@trimtab/core';
import { failedLaunch, type AgentLauncher, type LaunchResult, type LaunchSpec } from './agent-launcher.ts';
import { agentEnvironment, jsonLines, numberOrNull, promptWithRole, RUN_TOKEN_VARIABLE, runAgentProcess } from './agent-process.ts';
import type { LauncherSettings } from './claude-code-launcher.ts';
import { rewriteMcpUrlForContainer, runInContainerSandbox } from './container-sandbox.ts';

/** Where Codex keeps its login (ADR 0028). Its API key comes from Trimtab (ADR 0032). */
const CODEX_VARIABLES = ['OPENAI_BASE_URL', 'CODEX_HOME'];

function codexHomeOf(env: NodeJS.ProcessEnv): string {
  return env.CODEX_HOME ?? join(homedir(), '.codex');
}

/** Whether `codex login` was run for the account the server runs as. */
function hasCodexLogin(env: NodeJS.ProcessEnv): boolean {
  return existsSync(join(codexHomeOf(env), 'auth.json'));
}

let cachedWindowsServiceSession: boolean | null = null;

function readWindowsSession(): string | null {
  try {
    const out = execFileSync(
      'tasklist',
      ['/FI', `PID eq ${process.pid}`, '/FO', 'CSV', '/NH'],
      { encoding: 'utf8', windowsHide: true, timeout: 5000 },
    ).trim();
    // Format: "node.exe","190496","Services","0","150,168 K"
    const match = /^"[^"]*","[^"]*","([^"]*)","([^"]*)"/.exec(out);
    if (!match) return null;
    return match[2] === '0' ? '0' : (match[1] || null);
  } catch {
    return null;
  }
}

/**
 * Whether this Windows process is running in Session 0 (a Windows service).
 * Codex's `elevated` sandbox launches `codex-command-runner.exe` via `CreateProcessWithLogonW`,
 * which fails with STATUS_DLL_INIT_FAILED (0xC0000142) in Session 0's non-interactive window
 * station and causes every command to time out connecting to its input pipe. The `unelevated`
 * restricted-token backend runs in-session and works cleanly under Windows services.
 */
export function isWindowsServiceSession(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  querySession?: () => string | null,
): boolean {
  if (platform !== 'win32') return false;
  const sessionName = env.SESSIONNAME?.trim();
  if (sessionName) return sessionName.toLowerCase() === 'services';
  if (!querySession && cachedWindowsServiceSession !== null) return cachedWindowsServiceSession;
  const raw = querySession ? querySession() : readWindowsSession();
  // If we cannot confirm an interactive desktop session, fall back safely to `unelevated`.
  const service = raw === null || raw.toLowerCase() === 'services' || raw === '0';
  if (!querySession) cachedWindowsServiceSession = service;
  return service;
}

/**
 * On Windows, `--ignore-user-config` drops `[windows] sandbox` from `config.toml`, which causes
 * Codex to downgrade `--sandbox workspace-write` to read-only and refuse shell commands under
 * `approval_policy="never"`. Use `unelevated` inside Windows services (Session 0), where the
 * elevated helper cannot initialize; in interactive desktop sessions prefer the provisioned
 * `elevated` backend when present, otherwise fall back to `unelevated`.
 */
export function windowsSandboxMode(
  env: NodeJS.ProcessEnv = process.env,
  options: { platform?: NodeJS.Platform; serviceSession?: boolean } = {},
): 'elevated' | 'unelevated' {
  const service = options.serviceSession ?? isWindowsServiceSession(env, options.platform);
  if (service) return 'unelevated';
  return existsSync(join(codexHomeOf(env), '.sandbox', 'setup_marker.json')) ? 'elevated' : 'unelevated';
}

/** A TOML string for a `-c key=value` override. */
const toml = (value: string) => JSON.stringify(value);

export interface CodexArgumentOptions {
  platform?: NodeJS.Platform;
  windowsSandbox?: 'elevated' | 'unelevated';
}

/**
 * Codex's command line for a run (ADR 0028). `--ignore-user-config` leaves out the server user's
 * config.toml, so Trimtab is the only MCP server; it is required, so Codex stops if it can't reach
 * it. The sandbox is Codex's boundary: roles that write code get their worktree writable, every
 * other role reads only, and neither reaches the network. Codex has no per-tool allow list like
 * Claude Code's: within its sandbox it may run any command. Approvals are off, since nobody is there
 * to answer them; what leaves the machine goes through Trimtab's tools.
 */
export function codexArguments(spec: LaunchSpec, options: CodexArgumentOptions = {}): string[] {
  const writable = spec.role.workspace && (spec.role.tools.length === 0 || spec.role.tools.includes('Edit') || spec.role.tools.includes('Write'));
  const platform = options.platform ?? process.platform;
  const nativeWindows = platform === 'win32' && !spec.sandbox;
  return [
    'exec',
    '--json',
    '--ephemeral',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '--cd',
    spec.workDir,
    '--sandbox',
    writable ? 'workspace-write' : 'read-only',
    ...(nativeWindows ? ['-c', `windows.sandbox=${toml(options.windowsSandbox ?? 'unelevated')}`] : []),
    ...(spec.model ? ['--model', spec.model] : []),
    '-c',
    `approval_policy=${toml('never')}`,
    '-c',
    `mcp_servers.trimtab.url=${toml(spec.mcpUrl)}`,
    '-c',
    `mcp_servers.trimtab.bearer_token_env_var=${toml(RUN_TOKEN_VARIABLE)}`,
    '-c',
    'mcp_servers.trimtab.required=true',
    // Codex asks before every MCP tool call, and with approvals off it refuses them. Trimtab's tools
    // are the one place the policy decides, so Codex lets them through (found on a real run, 0.172).
    '-c',
    `mcp_servers.trimtab.default_tools_approval_mode=${toml('approve')}`,
    // The prompt comes on stdin.
    '-',
  ];
}

/** What `codex exec --json` reports, from its JSON Lines events. */
export function parseCodexEvents(stdout: string): Omit<LaunchResult, 'ok'> & { failed: string | null } {
  let result: string | null = null;
  let failed: string | null = null;
  let sessionId: string | null = null;
  let turns = 0;
  let inputTokens: number | null = null;
  let cachedInputTokens = 0;
  let outputTokens: number | null = null;
  for (const event of jsonLines(stdout)) {
    const item = typeof event.item === 'object' && event.item !== null ? (event.item as Record<string, unknown>) : null;
    if (event.type === 'thread.started' && typeof event.thread_id === 'string') sessionId = event.thread_id;
    if (event.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') result = item.text;
    if (event.type === 'turn.completed') {
      turns += 1;
      const usage = typeof event.usage === 'object' && event.usage !== null ? (event.usage as Record<string, unknown>) : {};
      const input = numberOrNull(usage.input_tokens) ?? 0;
      inputTokens = (inputTokens ?? 0) + input;
      cachedInputTokens += Math.max(0, Math.min(input, numberOrNull(usage.cached_input_tokens) ?? 0));
      outputTokens = (outputTokens ?? 0) + (numberOrNull(usage.output_tokens) ?? 0);
    }
    if (event.type === 'turn.failed' || event.type === 'error') {
      const error = typeof event.error === 'object' && event.error !== null ? (event.error as Record<string, unknown>).message : event.message;
      failed = typeof error === 'string' ? error : 'Codex reported an error';
    }
  }
  return { result, error: failed, failed, sessionId, costUsd: null, turns: turns || null, inputTokens, cachedInputTokens, outputTokens };
}

/** Runs OpenAI's Codex CLI headless for one run (ADR 0028). */
export class CodexLauncher implements AgentLauncher {
  readonly runtime = 'codex';
  readonly enforcesBudget = false;
  /** An API key set in Trimtab, else a `codex login` (a ChatGPT plan), else none. */
  readonly access: RuntimeAccess | null;
  readonly #settings: LauncherSettings;
  readonly #env: NodeJS.ProcessEnv;
  readonly #allowHostAuth: boolean;

  constructor(settings: LauncherSettings, env: NodeJS.ProcessEnv = process.env) {
    this.#settings = settings;
    this.#env = env;
    this.#allowHostAuth = settings.allowHostAuth !== false;
    this.access = settings.isolatedGateway ? 'gateway' : settings.apiKey ? 'api-key' : this.#allowHostAuth && hasCodexLogin(env) ? 'login' : null;
  }

  async launch(spec: LaunchSpec): Promise<LaunchResult> {
    const effectiveSpec = spec.sandbox
      ? { ...spec, workDir: '/workspace', mcpUrl: rewriteMcpUrlForContainer(spec.mcpUrl, spec.sandbox.mcpHostAlias) }
      : spec;
    const processRun = {
      command: this.#settings.command,
      args: [
        ...this.#settings.commandArgs,
        ...codexArguments(effectiveSpec, { windowsSandbox: windowsSandboxMode(this.#env) }),
      ],
      cwd: spec.workDir,
      // codex exec reads CODEX_API_KEY; OPENAI_API_KEY for what it calls besides.
      env: agentEnvironment(
        effectiveSpec,
        this.#allowHostAuth ? CODEX_VARIABLES : [],
        this.#env,
        this.#settings.apiKey ? { CODEX_API_KEY: this.#settings.apiKey, OPENAI_API_KEY: this.#settings.apiKey } : {},
      ),
      input: promptWithRole(effectiveSpec),
      signal: spec.signal,
      onOutput: spec.onOutput,
    };
    const writable = spec.role.workspace && (spec.role.tools.length === 0 || spec.role.tools.includes('Edit') || spec.role.tools.includes('Write'));
    const outcome = spec.sandbox
      ? await runInContainerSandbox(processRun, spec.sandbox, { runId: spec.runId, writable })
      : await runAgentProcess(processRun);
    if (!outcome.started) return failedLaunch(outcome.error);
    const { failed, ...parsed } = parseCodexEvents(outcome.stdout);
    const ok = outcome.code === 0 && failed === null && parsed.result !== null;
    const error = ok ? null : (failed ?? (outcome.stderr || `Codex exited with code ${outcome.code ?? 'none'} without an answer`));
    return { ...parsed, ok, error };
  }
}
