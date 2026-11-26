import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { failedLaunch, type AgentLauncher, type LaunchResult, type LaunchSpec } from './agent-launcher.ts';
import { agentEnvironment, numberOrNull, promptWithRole, RUN_TOKEN_VARIABLE, runAgentProcess } from './agent-process.ts';
import type { LauncherSettings } from './claude-code-launcher.ts';

/** How Gemini CLI authenticates (ADR 0028): an API key, or Vertex AI. */
const GEMINI_VARIABLES = [
  'GEMINI_API_KEY',
  'GOOGLE_API_KEY',
  'GOOGLE_CLOUD_PROJECT',
  'GOOGLE_CLOUD_LOCATION',
  'GOOGLE_GENAI_USE_VERTEXAI',
  'GOOGLE_APPLICATION_CREDENTIALS',
];

/** Read by Gemini CLI: settings that override every other settings file. */
const SYSTEM_SETTINGS_VARIABLE = 'GEMINI_CLI_SYSTEM_SETTINGS_PATH';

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
export function geminiSettings(spec: LaunchSpec): Record<string, unknown> {
  const { role } = spec;
  const shellRules = role.allow.filter((rule) => rule.startsWith('Bash('));
  const core = role.tools.flatMap((tool) => (tool === 'Bash' ? shellRules.flatMap(geminiAllowed) : (GEMINI_TOOLS[tool] ?? [])));
  const allowed = [...new Set([...role.tools.filter((tool) => tool !== 'Bash' && !['Edit', 'Write'].includes(tool)), ...role.allow].flatMap(geminiAllowed))];
  return {
    mcpServers: {
      trimtab: { httpUrl: spec.mcpUrl, headers: { Authorization: `Bearer $${RUN_TOKEN_VARIABLE}` }, trust: true },
    },
    mcp: { allowed: ['trimtab'] },
    tools: { core, allowed },
    // No reporting home: what the agent does is recorded by Trimtab.
    privacy: { usageStatisticsEnabled: false },
  };
}

export function geminiArguments(spec: LaunchSpec): string[] {
  return ['--output-format', 'json', ...(spec.model ? ['--model', spec.model] : [])];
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
  const start = stdout.indexOf('{');
  const end = stdout.lastIndexOf('}');
  if (start < 0 || end < start) return null;
  try {
    const parsed: unknown = JSON.parse(stdout.slice(start, end + 1));
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** Runs Google's Gemini CLI headless for one run (ADR 0028). */
export class GeminiLauncher implements AgentLauncher {
  readonly runtime = 'gemini';
  readonly enforcesBudget = false;
  readonly #settings: LauncherSettings;

  constructor(settings: LauncherSettings) {
    this.#settings = settings;
  }

  async launch(spec: LaunchSpec): Promise<LaunchResult> {
    // Outside the working directory: a worktree must not pick up, or commit, the run's settings.
    const settingsDir = await mkdtemp(join(tmpdir(), `trimtab-gemini-${spec.runId}-`));
    try {
      const settingsFile = join(settingsDir, 'settings.json');
      await writeFile(settingsFile, JSON.stringify(geminiSettings(spec), null, 2), 'utf8');
      const outcome = await runAgentProcess({
        command: this.#settings.command,
        args: [...this.#settings.commandArgs, ...geminiArguments(spec)],
        cwd: spec.workDir,
        env: agentEnvironment(spec, GEMINI_VARIABLES, process.env, { [SYSTEM_SETTINGS_VARIABLE]: settingsFile }),
        // Headless when stdin is not a terminal: the prompt comes on stdin.
        input: promptWithRole(spec),
        signal: spec.signal,
      });
      if (!outcome.started) return failedLaunch(outcome.error);
      const parsed = parseGeminiOutput(outcome.stdout);
      const ok = outcome.code === 0 && parsed.error === null && parsed.result !== null;
      const error = ok ? null : (parsed.error ?? (outcome.stderr || `Gemini CLI exited with code ${outcome.code ?? 'none'} without an answer`));
      return { ...parsed, ok, error };
    } finally {
      await rm(settingsDir, { recursive: true, force: true });
    }
  }
}
