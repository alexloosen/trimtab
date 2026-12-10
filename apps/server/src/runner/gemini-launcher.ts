import type { RuntimeAccess } from '@trimtab/core';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failedLaunch, type AgentLauncher, type LaunchResult, type LaunchSpec } from './agent-launcher.ts';
import { agentEnvironment, numberOrNull, promptWithRole, RUN_TOKEN_VARIABLE, runAgentProcess } from './agent-process.ts';
import type { LauncherSettings } from './claude-code-launcher.ts';
import { rewriteMcpUrlForContainer, runInContainerSandbox } from './container-sandbox.ts';

/** Vertex AI, which Gemini CLI may run through. Its API key comes from Trimtab (ADR 0032). */
const GEMINI_VARIABLES = [
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_APPLICATION_CREDENTIALS',
];

/**
 * Read by Gemini CLI: the home its `.gemini` folder is in. Each run gets one of its own, with
 * Trimtab's settings as its user settings and nothing of the server account's: no other MCP
 * servers, extensions or settings. System settings would be stronger, but Gemini CLI only reads them
 * from a folder an administrator owns, which a run's folder is not (found on a real run, 0.71).
 */
const HOME_VARIABLE = 'GEMINI_CLI_HOME';

/** Claude Code's tool names, as roles write them, to Gemini CLI's. */
const GEMINI_TOOLS: Record<string, string[]> = {
  Read: ['read_file', 'read_many_files', 'list_directory'],
  Glob: ['glob'],
  Grep: ['search_file_content'],
  Edit: ['replace'],
  Write: ['write_file'],
  Bash: ['run_shell_command'],
};

/** `Bash(git commit:*)` → `run_shell_command(git commit)`; plain tool names stay as they map. */
function geminiAllowed(rule: string): string[] {
  const bash = /^Bash\((.+?)(?::\*)?\)$/.exec(rule);
  if (bash) return [`run_shell_command(${bash[1]})`];
  return GEMINI_TOOLS[rule] ?? [];
}

/**
 * The settings for one run (ADR 0028): Trimtab as the only MCP server, its token read from the
 * environment where Gemini CLI expands `$VARIABLE` (never written into the file), and only the
 * role's tools. Shell commands are limited to the role's `Bash(...)` rules; a role without any has
 * no shell. Tools the role may use run without asking, since nobody is there to answer.
 */
export function geminiSettings(spec: LaunchSpec, access: RuntimeAccess | null = null): Record<string, unknown> {
  const { role } = spec;
  const shellRules = role.allow.filter((rule) => rule.startsWith('Bash('));
  const core = role.tools.flatMap((tool) => (tool === 'Bash' ? shellRules.flatMap(geminiAllowed) : (GEMINI_TOOLS[tool] ?? [])));
  const allowed = [...new Set([...role.tools.filter((tool) => tool !== 'Bash' && !['Edit', 'Write'].includes(tool)), ...role.allow].flatMap(geminiAllowed))];
  const auth = access === 'api-key' ? 'gemini-api-key' : access === 'cloud' ? 'vertex-ai' : null;
  return {
    mcpServers: {
      trimtab: { httpUrl: spec.mcpUrl, headers: { Authorization: `Bearer $${RUN_TOKEN_VARIABLE}` }, trust: true },
    },
    mcp: { allowed: ['trimtab'] },
    tools: { core, allowed },
    ...(auth ? { security: { auth: { selectedType: auth } } } : {}),
    // No reporting home: what the agent does is recorded by Trimtab.
    privacy: { usageStatisticsEnabled: false },
  };
}

/**
 * `--skip-trust`: a run's directory is new each time, and Gemini CLI refuses untrusted folders
 * without a terminal to ask in. `--prompt` forces headless mode; it is appended to the prompt that
 * comes on stdin, so it only says to begin.
 */
export function geminiArguments(spec: LaunchSpec): string[] {
  return ['--output-format', 'json', '--skip-trust', '--prompt', 'Begin with the task above.', ...(spec.model ? ['--model', spec.model] : [])];
}

/** What `gemini --output-format json` reports: one object with the answer and per-model token counts. */
export function parseGeminiOutput(stdout: string): Omit<LaunchResult, 'ok'> {
  const parsed = outermostObject(stdout);
  if (!parsed) return { result: null, error: null, sessionId: null, costUsd: null, turns: null, inputTokens: null, outputTokens: null };
  const error = typeof parsed.error === 'object' && parsed.error !== null ? (parsed.error as Record<string, unknown>).message : null;
  const stats = typeof parsed.stats === 'object' && parsed.stats !== null ? (parsed.stats as Record<string, unknown>) : {};
  const models = typeof stats.models === 'object' && stats.models !== null ? Object.values(stats.models as Record<string, unknown>) : [];
  let inputTokens: number | null = null;
  let outputTokens: number | null = null;
  for (const model of models) {
    const tokens = (model as { tokens?: Record<string, unknown> }).tokens ?? {};
    inputTokens = (inputTokens ?? 0) + (numberOrNull(tokens.prompt) ?? numberOrNull(tokens.input) ?? 0);
    outputTokens = (outputTokens ?? 0) + (numberOrNull(tokens.candidates) ?? numberOrNull(tokens.output) ?? 0);
  }
  return {
    result: typeof parsed.response === 'string' ? parsed.response : null,
    error: typeof error === 'string' ? error : null,
    sessionId: typeof parsed.session_id === 'string' ? parsed.session_id : null,
    costUsd: null,
    turns: null,
    inputTokens,
    outputTokens,
  };
}

/** The JSON object Gemini CLI prints, pretty-printed over many lines, possibly after a notice. */
function outermostObject(stdout: string): Record<string, unknown> | null {
  const end = stdout.lastIndexOf('}');
  // The whole output, or else the last object that starts a line: on stderr, retry logs come first.
  for (const start of [stdout.indexOf('{'), stdout.lastIndexOf('\n{') + 1]) {
    if (start < 0 || end < start) continue;
    try {
      const parsed: unknown = JSON.parse(stdout.slice(start, end + 1));
      if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // Not JSON from here; try the next start.
    }
  }
  return null;
}

/** Runs Google's Gemini CLI headless for one run (ADR 0028). */
export class GeminiLauncher implements AgentLauncher {
  readonly runtime = 'gemini';
  readonly enforcesBudget = false;
  /**
   * An API key set in Trimtab, or Vertex AI. A run has a home of its own (see launch), so a login of
   * the server account isn't there to use.
   */
  readonly access: RuntimeAccess | null;
  readonly #settings: LauncherSettings;
  readonly #env: NodeJS.ProcessEnv;
  readonly #allowHostAuth: boolean;

  constructor(settings: LauncherSettings, env: NodeJS.ProcessEnv = process.env) {
    this.#settings = settings;
    this.#env = env;
    this.#allowHostAuth = settings.allowHostAuth !== false;
    this.access = settings.apiKey ? 'api-key' : this.#allowHostAuth && env.GOOGLE_GENAI_USE_VERTEXAI === 'true' ? 'cloud' : null;
  }

  async launch(spec: LaunchSpec): Promise<LaunchResult> {
    // Outside the working directory: a worktree must not pick up, or commit, the run's settings.
    const home = await mkdtemp(join(tmpdir(), `trimtab-gemini-${spec.runId}-`));
    try {
      const effectiveSpec = spec.sandbox
        ? { ...spec, mcpUrl: rewriteMcpUrlForContainer(spec.mcpUrl, spec.sandbox.mcpHostAlias) }
        : spec;
      const containerHome = '/tmp/trimtab-gemini-home';
      await mkdir(join(home, '.gemini'));
      await writeFile(join(home, '.gemini', 'settings.json'), JSON.stringify(geminiSettings(effectiveSpec, this.access), null, 2), 'utf8');
      const processRun = {
        command: this.#settings.command,
        args: [...this.#settings.commandArgs, ...geminiArguments(effectiveSpec)],
        cwd: spec.workDir,
        env: agentEnvironment(
          effectiveSpec,
          this.#allowHostAuth ? GEMINI_VARIABLES : [],
          this.#env,
          { [HOME_VARIABLE]: spec.sandbox ? containerHome : home, ...(this.#settings.apiKey ? { GEMINI_API_KEY: this.#settings.apiKey } : {}) },
        ),
        // The prompt comes on stdin; --prompt only adds that it should begin (see geminiArguments).
        input: promptWithRole(effectiveSpec),
        signal: spec.signal,
        onOutput: spec.onOutput,
      };
      const writable = spec.role.workspace && (spec.role.tools.length === 0 || spec.role.tools.includes('Edit') || spec.role.tools.includes('Write'));
      const outcome = spec.sandbox
        ? await runInContainerSandbox(processRun, spec.sandbox, {
            runId: spec.runId,
            writable,
            extraMounts: [{ hostPath: home, containerPath: containerHome, readOnly: false }],
          })
        : await runAgentProcess(processRun);
      if (!outcome.started) return failedLaunch(outcome.error);
      const parsed = parseGeminiOutput(outcome.stdout);
      const ok = outcome.code === 0 && parsed.error === null && parsed.result !== null;
      // Errors before the session starts, e.g. a missing API key, come as the same JSON on stderr.
      const reported = parsed.error ?? parseGeminiOutput(outcome.stderr).error;
      const error = ok ? null : (reported ?? (outcome.stderr || `Gemini CLI exited with code ${outcome.code ?? 'none'} without an answer`));
      return { ...parsed, ok, error };
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  }
}
