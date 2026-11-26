import { failedLaunch, type AgentLauncher, type LaunchResult, type LaunchSpec } from './agent-launcher.ts';
import { agentEnvironment, jsonLines, numberOrNull, promptWithRole, RUN_TOKEN_VARIABLE, runAgentProcess } from './agent-process.ts';
import type { LauncherSettings } from './claude-code-launcher.ts';

/** How Codex authenticates and where it keeps its login (ADR 0028). */
const CODEX_VARIABLES = ['OPENAI_API_KEY', 'CODEX_API_KEY', 'OPENAI_BASE_URL', 'CODEX_HOME'];

/** A TOML string for a `-c key=value` override. */
const toml = (value: string) => JSON.stringify(value);

/**
 * Codex's command line for a run (ADR 0028). `--ignore-user-config` leaves out the server user's
 * config.toml, so Trimtab is the only MCP server; it is required, so Codex stops if it can't reach
 * it. The sandbox is Codex's boundary: roles that write code get their worktree writable, every
 * other role reads only, and neither reaches the network. Codex has no per-tool allow list like
 * Claude Code's: within its sandbox it may run any command. Approvals are off, since nobody is there
 * to answer them; what leaves the machine goes through Trimtab's tools.
 */
export function codexArguments(spec: LaunchSpec): string[] {
  return [
    'exec',
    '--json',
    '--ephemeral',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '--cd',
    spec.workDir,
    '--sandbox',
    spec.role.workspace ? 'workspace-write' : 'read-only',
    ...(spec.model ? ['--model', spec.model] : []),
    '-c',
    `approval_policy=${toml('never')}`,
    '-c',
    `mcp_servers.trimtab.url=${toml(spec.mcpUrl)}`,
    '-c',
    `mcp_servers.trimtab.bearer_token_env_var=${toml(RUN_TOKEN_VARIABLE)}`,
    '-c',
    'mcp_servers.trimtab.required=true',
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
  let outputTokens: number | null = null;
  for (const event of jsonLines(stdout)) {
    const item = typeof event.item === 'object' && event.item !== null ? (event.item as Record<string, unknown>) : null;
    if (event.type === 'thread.started' && typeof event.thread_id === 'string') sessionId = event.thread_id;
    if (event.type === 'item.completed' && item?.type === 'agent_message' && typeof item.text === 'string') result = item.text;
    if (event.type === 'turn.completed') {
      turns += 1;
      const usage = typeof event.usage === 'object' && event.usage !== null ? (event.usage as Record<string, unknown>) : {};
      inputTokens = (inputTokens ?? 0) + (numberOrNull(usage.input_tokens) ?? 0);
      outputTokens = (outputTokens ?? 0) + (numberOrNull(usage.output_tokens) ?? 0);
    }
    if (event.type === 'turn.failed' || event.type === 'error') {
      const error = typeof event.error === 'object' && event.error !== null ? (event.error as Record<string, unknown>).message : event.message;
      failed = typeof error === 'string' ? error : 'Codex reported an error';
    }
  }
  // Codex reports tokens, not money; Trimtab works out the cost from the assignment's pricing.
  return { result, error: failed, failed, sessionId, costUsd: null, turns: turns || null, inputTokens, outputTokens };
}

/** Runs OpenAI's Codex CLI headless for one run (ADR 0028). */
export class CodexLauncher implements AgentLauncher {
  readonly runtime = 'codex';
  readonly enforcesBudget = false;
  readonly #settings: LauncherSettings;

  constructor(settings: LauncherSettings) {
    this.#settings = settings;
  }

  async launch(spec: LaunchSpec): Promise<LaunchResult> {
    const outcome = await runAgentProcess({
      command: this.#settings.command,
      args: [...this.#settings.commandArgs, ...codexArguments(spec)],
      cwd: spec.workDir,
      env: agentEnvironment(spec, CODEX_VARIABLES),
      input: promptWithRole(spec),
      signal: spec.signal,
    });
    if (!outcome.started) return failedLaunch(outcome.error);
    const { failed, ...parsed } = parseCodexEvents(outcome.stdout);
    const ok = outcome.code === 0 && failed === null && parsed.result !== null;
    const error = ok ? null : (failed ?? (outcome.stderr || `Codex exited with code ${outcome.code ?? 'none'} without an answer`));
    return { ...parsed, ok, error };
  }
}
