import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { spawn } from 'node:child_process';
import type { LaunchSpec } from './agent-launcher.ts';

/** Read by the agent programs from the environment when they connect to Trimtab's MCP endpoint. */
export const RUN_TOKEN_VARIABLE = 'TRIMTAB_RUN_TOKEN';

/**
 * Variables every agent process inherits. Everything else, above all the database URL and
 * Trimtab's own credentials (GitHub token, SMTP password), stays with the server. Each runtime adds
 * the few it authenticates with.
 */
const SYSTEM_VARIABLES = [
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
];

/** The agent's environment: system variables, the runtime's own (`inherit`), the run token and the git identity. */
export function agentEnvironment(
  spec: LaunchSpec,
  inherit: readonly string[],
  source: NodeJS.ProcessEnv = process.env,
  extra: Record<string, string> = {},
): Record<string, string> {
  const names = new Set([...SYSTEM_VARIABLES, ...inherit].map((name) => name.toUpperCase()));
  const env: Record<string, string> = {};
  // Windows spells some names in mixed case (Path), so compare case-insensitively.
  for (const [name, value] of Object.entries(source)) {
    if (value !== undefined && names.has(name.toUpperCase())) env[name] = value;
  }
  // Host worktrees are checked out with GIT_LFS_SKIP_SMUDGE=1; disabling LFS filters prevents
  // read-only or restricted sandboxes from failing when git status/diff scans untouched LFS pointers.
  const disableLfsFilters = spec.role.workspace && !spec.sandbox?.required;
  return {
    ...env,
    ...extra,
    [RUN_TOKEN_VARIABLE]: spec.token,
    GIT_OPTIONAL_LOCKS: '0',
    ...(disableLfsFilters
      ? {
          GIT_LFS_SKIP_SMUDGE: '1',
          GIT_CONFIG_COUNT: '4',
          GIT_CONFIG_KEY_0: 'filter.lfs.process',
          GIT_CONFIG_VALUE_0: '',
          GIT_CONFIG_KEY_1: 'filter.lfs.clean',
          GIT_CONFIG_VALUE_1: '',
          GIT_CONFIG_KEY_2: 'filter.lfs.smudge',
          GIT_CONFIG_VALUE_2: '',
          GIT_CONFIG_KEY_3: 'filter.lfs.required',
          GIT_CONFIG_VALUE_3: 'false',
        }
      : {}),
    GIT_AUTHOR_NAME: spec.author.name,
    GIT_AUTHOR_EMAIL: spec.author.email,
    GIT_COMMITTER_NAME: spec.author.name,
    GIT_COMMITTER_EMAIL: spec.author.email,
  };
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

export interface ProcessRun {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  /** Sent through stdin: command-line arguments get mangled on Windows when they contain quotes. */
  input: string;
  signal: AbortSignal;
  /** Optional live output callback invoked as stdout/stderr chunks arrive. */
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void;
}

/** How an agent process ended: its exit code and output, or why it couldn't start. */
export type ProcessOutcome = { started: false; error: string } | { started: true; code: number | null; stdout: string; stderr: string };

const MAX_STDERR = 4000;

/** The script an npm `.cmd` shim runs with Node, e.g. `"%dp0%\node_modules\@openai\codex\bin\codex.js"`. */
const NPM_SHIM_SCRIPT = /"%dp0%\\(node_modules\\[^"]+\.(?:c|m)?js)"/;

/**
 * The program to start and its arguments. On Windows, npm installs programs such as Codex CLI and
 * Gemini CLI as `.cmd` shims, which Node can't start without a shell, and a shell would have to
 * quote every argument right. So a shim, named with its path or found on the PATH, is replaced by
 * the script it runs, started with this Node. Programs with an `.exe` (Claude Code) and every other
 * platform are left alone.
 */
export function resolveProgram(
  command: string,
  args: string[],
  options: { platform?: NodeJS.Platform; path?: string; nodePath?: string } = {},
): { command: string; args: string[] } {
  const { platform = process.platform, path = process.env.PATH ?? process.env.Path ?? '', nodePath = process.execPath } = options;
  if (platform !== 'win32') return { command, args };
  const viaShim = (shim: string) => {
    const script = NPM_SHIM_SCRIPT.exec(readFileSync(shim, 'utf8'))?.[1];
    return script ? { command: nodePath, args: [join(dirname(shim), script), ...args] } : { command, args };
  };
  if (/[\\/]/.test(command) || extname(command) !== '') {
    return extname(command).toLowerCase() === '.cmd' && existsSync(command) ? viaShim(command) : { command, args };
  }
  for (const dir of path.split(';').filter(Boolean)) {
    if (existsSync(join(dir, `${command}.exe`))) return { command, args };
    const shim = join(dir, `${command}.cmd`);
    if (existsSync(shim)) return viaShim(shim);
  }
  return { command, args };
}

/** Runs an agent program to its end, or until the signal aborts, which kills it with what it started. */
export function runAgentProcess(run: ProcessRun): Promise<ProcessOutcome> {
  return new Promise((resolve) => {
    const program = resolveProgram(run.command, run.args);
    const child = spawn(program.command, program.args, { cwd: run.cwd, env: run.env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
      stdout += chunk;
      run.onOutput?.('stdout', chunk);
    });
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-MAX_STDERR);
      run.onOutput?.('stderr', chunk);
    });

    const abort = () => child.pid !== undefined && killTree(child.pid);
    if (run.signal.aborted) abort();
    run.signal.addEventListener('abort', abort, { once: true });

    child.on('error', (error) => {
      run.signal.removeEventListener('abort', abort);
      resolve({ started: false, error: `Could not start ${run.command}: ${error.message}` });
    });
    child.on('close', (code) => {
      run.signal.removeEventListener('abort', abort);
      resolve({ started: true, code, stdout, stderr: stderr.trim() });
    });
    child.stdin.on('error', () => {
      // The process ended before reading its prompt; 'close' reports why.
    });
    child.stdin.end(run.input, 'utf8');
  });
}

/** Ahead of the task for runtimes without a way to add to their system prompt: the role's instructions. */
export function promptWithRole(spec: LaunchSpec): string {
  return `${spec.role.instructions}\n\n---\n\n${spec.prompt}`;
}

/** One JSON value per line, skipping what isn't JSON (some programs print notices between events). */
export function jsonLines(text: string): Record<string, unknown>[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.startsWith('{'))
    .flatMap((line) => {
      try {
        const parsed: unknown = JSON.parse(line);
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? [parsed as Record<string, unknown>] : [];
      } catch {
        return [];
      }
    });
}

export const numberOrNull = (value: unknown): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);
