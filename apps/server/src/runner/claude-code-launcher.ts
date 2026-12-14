import type { RuntimeAccess } from '@trimtab/core';
import { failedLaunch, type AgentLauncher, type LaunchResult, type LaunchSpec } from './agent-launcher.ts';
import { agentEnvironment, jsonLines, numberOrNull, RUN_TOKEN_VARIABLE, runAgentProcess } from './agent-process.ts';
import { rewriteMcpUrlForContainer, runInContainerSandbox } from './container-sandbox.ts';

/** How Trimtab starts an agent program: the same settings for every runtime (ADR 0028). */
export interface LauncherSettings {
  /** The executable, e.g. `claude`, or another program in tests. */
  command: string;
  /** Arguments before the program's own, e.g. a script when `command` is node. */
  commandArgs: string[];
  /** The server's limit per run; null for none. Only runtimes that enforce a budget get it. */
  maxBudgetUsd: number | null;
  /** The runtime's API key as set in Trimtab (ADR 0032); null to use a login or a cloud's credentials. */
  apiKey?: string | null;
  /**
   * Whether the launcher may fall back to the server account's login or cloud credentials.
   * True for the default tenant; false for other tenants so they never spend the host's credentials.
   */
  allowHostAuth?: boolean;
  /** The reviewed image routes requests to the installation's isolated model proxy. */
  isolatedGateway?: boolean;
}

/** Where Claude Code keeps its configuration, and a cloud it may run through. Its API key comes from Trimtab (ADR 0032). */
const CLAUDE_VARIABLES = ['ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CONFIG_DIR'];

/**
 * Claude Code's command line for a run. `--restricted` removes the tools that run code or fetch
 * from the web unless the role names them, ignores settings files (a repository can't widen its own
 * agent's permissions), and keeps file tools inside the working directory. `--strict-mcp-config`
 * leaves Trimtab as the only MCP server. In print mode, a tool call that no rule allows is denied.
 */
export function claudeArguments(spec: LaunchSpec, settings: Pick<LauncherSettings, 'maxBudgetUsd'>): string[] {
  const mcpConfig = {
    mcpServers: {
      trimtab: { type: 'http', url: spec.mcpUrl, headers: { Authorization: `Bearer \${${RUN_TOKEN_VARIABLE}}` } },
    },
  };
  const { role } = spec;
  // The tighter of the server's per-run limit and what the policy's cost budgets leave.
  const limits = [settings.maxBudgetUsd, spec.maxBudgetUsd].filter((limit) => limit !== null);
  const budget = limits.length > 0 ? Math.min(...limits) : null;
  return [
    '--print',
    '--output-format',
    'json',
    '--restricted',
    '--strict-mcp-config',
    '--mcp-config',
    JSON.stringify(mcpConfig),
    '--append-system-prompt',
    role.instructions,
    '--tools',
    role.tools.join(','),
    ...(spec.model ? ['--model', spec.model] : []),
    ...(budget !== null ? ['--max-budget-usd', budget.toFixed(2)] : []),
    // Variadic, so it comes last.
    '--allowedTools',
    'mcp__trimtab__*',
    ...role.allow,
  ];
}

/** Runs Claude Code headless for one run (ADR 0010). */
export class ClaudeCodeLauncher implements AgentLauncher {
  readonly runtime = 'claude-code';
  readonly enforcesBudget = true;
  /**
   * Without a key or a cloud, Claude Code uses the login of the account the server runs as. Where
   * that login lives differs by platform (a file, the macOS keychain), so it is assumed, and a run
   * without one fails with Claude Code's own message.
   */
  readonly access: RuntimeAccess | null;
  readonly #settings: LauncherSettings;
  readonly #env: NodeJS.ProcessEnv;
  readonly #allowHostAuth: boolean;

  constructor(settings: LauncherSettings, env: NodeJS.ProcessEnv = process.env) {
    this.#settings = settings;
    this.#env = env;
    this.#allowHostAuth = settings.allowHostAuth !== false;
    this.access = settings.isolatedGateway ? 'gateway' : settings.apiKey
      ? 'api-key'
      : !this.#allowHostAuth
        ? null
        : env.CLAUDE_CODE_USE_BEDROCK || env.CLAUDE_CODE_USE_VERTEX
          ? 'cloud'
          : 'login';
  }

  async launch(spec: LaunchSpec): Promise<LaunchResult> {
    const effectiveSpec = spec.sandbox
      ? { ...spec, mcpUrl: rewriteMcpUrlForContainer(spec.mcpUrl, spec.sandbox.mcpHostAlias) }
      : spec;
    const processRun = {
      command: this.#settings.command,
      args: [...this.#settings.commandArgs, ...claudeArguments(effectiveSpec, this.#settings)],
      cwd: spec.workDir,
      env: agentEnvironment(
        effectiveSpec,
        this.#allowHostAuth ? CLAUDE_VARIABLES : [],
        this.#env,
        this.#settings.apiKey ? { ANTHROPIC_API_KEY: this.#settings.apiKey } : {},
      ),
      input: spec.prompt,
      signal: spec.signal,
      onOutput: spec.onOutput,
    };
    const writable = spec.role.workspace && (spec.role.tools.length === 0 || spec.role.tools.includes('Edit') || spec.role.tools.includes('Write'));
    const outcome = spec.sandbox
      ? await runInContainerSandbox(processRun, spec.sandbox, { runId: spec.runId, writable })
      : await runAgentProcess(processRun);
    if (!outcome.started) return failedLaunch(outcome.error);
    // `claude --print --output-format json` ends with one result object.
    const parsed = jsonLines(outcome.stdout).at(-1);
    if (!parsed) return failedLaunch(`The agent exited with code ${outcome.code ?? 'none'} without a result${outcome.stderr ? `: ${outcome.stderr}` : ''}`);
    const ok = parsed.is_error !== true && outcome.code === 0;
    const result = typeof parsed.result === 'string' ? parsed.result : null;
    const usage = typeof parsed.usage === 'object' && parsed.usage !== null ? (parsed.usage as Record<string, unknown>) : {};
    return {
      ok,
      result,
      error: ok ? null : (result ?? (typeof parsed.subtype === 'string' ? parsed.subtype : `exit code ${outcome.code ?? 'none'}`)),
      sessionId: typeof parsed.session_id === 'string' ? parsed.session_id : null,
      costUsd: numberOrNull(parsed.total_cost_usd),
      turns: numberOrNull(parsed.num_turns),
      inputTokens: numberOrNull(usage.input_tokens),
      outputTokens: numberOrNull(usage.output_tokens),
    };
  }
}
