import { spawn } from 'node:child_process';
import type { AgentLauncher, LaunchResult, LaunchSpec } from './agent-launcher.ts';

export interface ClaudeCodeSettings {
  /** The `claude` executable, or another program in tests. */
  command: string;
  /** Arguments before Claude Code's own, e.g. a script when `command` is node. */
  commandArgs: string[];
  /** Passed as `--max-budget-usd`; null for no limit. */
  maxBudgetUsd: number | null;
}

/** Read by Claude Code from the environment when it expands the MCP configuration. */
export const RUN_TOKEN_VARIABLE = 'TRIMTAB_RUN_TOKEN';

/**
 * Variables the agent process inherits. Everything else, above all the database URL and Trimtab's
 * own credentials (GitHub token, SMTP password), stays with the server.
 */
const INHERITED = new Set([
  'PATH',
  'PATHEXT',
  'SYSTEMROOT',
  'WINDIR',
  'COMSPEC',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'TMPDIR',
  'USERNAME',
  'USER',
  'LANG',
  'LC_ALL',
  'TERM',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  // How Claude Code itself authenticates and where it keeps its configuration.
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_BASE_URL',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
  'CLAUDE_CONFIG_DIR',
]);

export function agentEnvironment(spec: LaunchSpec, source: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  // Windows spells some names in mixed case (Path), so compare case-insensitively.
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && INHERITED.has(name.toUpperCase())) env[name] = value;
  }
  return {
    ...env,
    [RUN_TOKEN_VARIABLE]: spec.token,
    GIT_AUTHOR_NAME: spec.author.name,
    GIT_AUTHOR_EMAIL: spec.author.email,
    GIT_COMMITTER_NAME: spec.author.name,
    GIT_COMMITTER_EMAIL: spec.author.email,
  };
}

/**
 * Claude Code's command line for a run. `--restricted` removes the tools that run code or fetch
 * from the web unless the role names them, ignores settings files (a repository can't widen its own
 * agent's permissions), and keeps file tools inside the working directory. `--strict-mcp-config`
 * leaves Trimtab as the only MCP server. In print mode, a tool call that no rule allows is denied.
 */
export function claudeArguments(spec: LaunchSpec, settings: Pick<ClaudeCodeSettings, 'maxBudgetUsd'>): string[] {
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
    ...(role.model ? ['--model', role.model] : []),
    ...(budget !== null ? ['--max-budget-usd', budget.toFixed(2)] : []),
    // Variadic, so it comes last.
    '--allowedTools',
    'mcp__trimtab__*',
    ...role.allow,
  ];
}

/** What `claude --print --output-format json` writes when it ends. */
interface ClaudeResult {
  is_error?: boolean;
  subtype?: string;
  result?: string;
  session_id?: string;
  total_cost_usd?: number;
  num_turns?: number;
}

const MAX_STDERR = 4000;

function parseResult(stdout: string): ClaudeResult | null {
  const last = stdout.trim().split(/\r?\n/).at(-1);
  if (!last) return null;
  try {
    const parsed: unknown = JSON.parse(last);
    return typeof parsed === 'object' && parsed !== null ? (parsed as ClaudeResult) : null;
  } catch {
    return null;
  }
}

/** Ends the process and what it started (on Windows, killing the parent alone leaves its children running). */
function killTree(pid: number): void {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      // It ended on its own in the meantime.
    }
  }
}

/** Runs Claude Code headless for one run (ADR 0010). */
export class ClaudeCodeLauncher implements AgentLauncher {
  readonly #settings: ClaudeCodeSettings;

  constructor(settings: ClaudeCodeSettings) {
    this.#settings = settings;
  }

  launch(spec: LaunchSpec): Promise<LaunchResult> {
    return new Promise((resolve) => {
      const child = spawn(this.#settings.command, [...this.#settings.commandArgs, ...claudeArguments(spec, this.#settings)], {
        cwd: spec.workDir,
        env: agentEnvironment(spec),
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
      let stdout = '';
      let stderr = '';
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr = (stderr + chunk).slice(-MAX_STDERR)));

      const abort = () => child.pid !== undefined && killTree(child.pid);
      if (spec.signal.aborted) abort();
      spec.signal.addEventListener('abort', abort, { once: true });

      const failed = (error: string): LaunchResult => ({ ok: false, result: null, error, sessionId: null, costUsd: null, turns: null });
      child.on('error', (error) => {
        spec.signal.removeEventListener('abort', abort);
        resolve(failed(`Could not start ${this.#settings.command}: ${error.message}`));
      });
      child.on('close', (code) => {
        spec.signal.removeEventListener('abort', abort);
        const parsed = parseResult(stdout);
        if (!parsed) {
          resolve(failed(`The agent exited with code ${code ?? 'none'} without a result${stderr.trim() ? `: ${stderr.trim()}` : ''}`));
          return;
        }
        const ok = parsed.is_error !== true && code === 0;
        resolve({
          ok,
          result: parsed.result ?? null,
          error: ok ? null : (parsed.result ?? parsed.subtype ?? `exit code ${code ?? 'none'}`),
          sessionId: parsed.session_id ?? null,
          costUsd: parsed.total_cost_usd ?? null,
          turns: parsed.num_turns ?? null,
        });
      });

      // The prompt goes through stdin: command-line arguments get mangled on Windows when they contain quotes.
      child.stdin.on('error', () => {
        // The process ended before reading its prompt; 'close' reports why.
      });
      child.stdin.end(spec.prompt, 'utf8');
    });
  }
}
