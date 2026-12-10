import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { runAgentProcess, type ProcessOutcome, type ProcessRun } from './agent-process.ts';

/** Docker container sandbox settings for isolated agent execution (ADR 0036). */
export interface ContainerSandboxSettings {
  /** Docker CLI binary (installation-only, default `docker`). */
  dockerCommand: string;
  /** Container image containing the agent runtime and build/test toolchain. */
  image: string;
  /** CPU limit passed to `--cpus`. */
  cpus: number;
  /** Memory limit passed to `--memory` (e.g. `2g`). */
  memory: string;
  /** Max processes inside the container (`--pids-limit`). */
  pidsLimit: number;
  /** Docker network mode (`none`, custom internal bridge, or null for default isolated bridge). */
  network: string | null;
  /** Hostname inside the container that resolves to the Trimtab host gateway. */
  mcpHostAlias: string;
}

export const DEFAULT_CONTAINER_SANDBOX: ContainerSandboxSettings = {
  dockerCommand: 'docker',
  image: 'node:24-bookworm-slim',
  cpus: 2,
  memory: '2g',
  pidsLimit: 256,
  network: null,
  mcpHostAlias: 'host.docker.internal',
};

export interface ExtraMount {
  hostPath: string;
  containerPath: string;
  readOnly?: boolean;
}

export interface DockerSandboxOptions {
  runId: string;
  workDir: string;
  writable: boolean;
  /** Environment variable names to forward from the spawned docker process environment (values never appear in argv). */
  envKeys: readonly string[];
  command: string;
  args: readonly string[];
  settings: ContainerSandboxSettings;
  extraMounts?: readonly ExtraMount[];
}

/**
 * Rewrites a loopback MCP URL (`127.0.0.1`, `localhost`, `[::1]`) so an agent running inside a
 * Docker container can reach Trimtab's MCP gateway on the host while remaining isolated from the internet.
 */
export function rewriteMcpUrlForContainer(mcpUrl: string, hostAlias = DEFAULT_CONTAINER_SANDBOX.mcpHostAlias): string {
  try {
    const parsed = new URL(mcpUrl);
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost' || parsed.hostname === '[::1]' || parsed.hostname === '::1') {
      parsed.hostname = hostAlias;
      return parsed.toString();
    }
    return mcpUrl;
  } catch {
    return mcpUrl;
  }
}

/** Deterministic container name derived from the run id so cancellation can force-remove it cleanly. */
export function sandboxContainerName(runId: string): string {
  const safe = runId.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 32) || 'run';
  return `trimtab-run-${safe}`;
}

/**
 * Detects if `workDir` is a git worktree whose `.git` file points to an external `.git/worktrees/<id>`
 * directory. Returns the git common directory if present so git commands work inside the container
 * without mounting unrelated repositories.
 */
export function detectWorktreeGitDir(workDir: string): string | null {
  const dotGit = resolve(workDir, '.git');
  if (!existsSync(dotGit)) return null;
  try {
    const raw = readFileSync(dotGit, 'utf8').trim();
    const match = /^gitdir:\s*(.+)$/m.exec(raw);
    if (!match?.[1]) return null;
    const gitDir = isAbsolute(match[1].trim()) ? match[1].trim() : resolve(workDir, match[1].trim());
    // Worktree gitdir lives at `<repo>/.git/worktrees/<name>`; mounting `<repo>/.git` lets git resolve objects/refs.
    if (/[\\/]\.git[\\/]worktrees[\\/]/i.test(gitDir)) {
      return dirname(dirname(gitDir));
    }
    return gitDir;
  } catch {
    return null;
  }
}

/**
 * Builds the `docker run` argument vector for a hardened, ephemeral agent sandbox container:
 * - Drops all Linux capabilities and blocks privilege escalation.
 * - Uses a read-only root filesystem with a bounded `/tmp` tmpfs.
 * - Enforces CPU, memory, and PID limits.
 * - Mounts ONLY the case worktree (read-only for inspection roles, read-write for coding roles).
 * - Forwards allowlisted environment variables by name only (`-e NAME`) so secrets never appear in argv.
 */
export function dockerSandboxArguments(options: DockerSandboxOptions): string[] {
  const { settings, workDir, writable, envKeys, command, args, extraMounts = [] } = options;
  const containerName = sandboxContainerName(options.runId);
  const dockerArgs: string[] = [
    'run',
    '--rm',
    '--init',
    '--interactive',
    '--name',
    containerName,
    '--cpus',
    String(settings.cpus),
    '--memory',
    settings.memory,
    '--pids-limit',
    String(settings.pidsLimit),
    '--cap-drop=ALL',
    '--security-opt=no-new-privileges:true',
    '--read-only',
    '--tmpfs',
    '/tmp:rw,nosuid,size=512m',
  ];

  if (settings.network) {
    dockerArgs.push('--network', settings.network);
  }
  if (settings.network !== 'none') {
    dockerArgs.push('--add-host', `${settings.mcpHostAlias}:host-gateway`);
  }

  dockerArgs.push('-v', `${workDir}:/workspace:${writable ? 'rw' : 'ro'}`, '-w', '/workspace');

  const worktreeGit = detectWorktreeGitDir(workDir);
  if (worktreeGit) {
    dockerArgs.push('-v', `${worktreeGit}:${worktreeGit}:${writable ? 'rw' : 'ro'}`);
  }

  for (const mount of extraMounts) {
    dockerArgs.push('-v', `${mount.hostPath}:${mount.containerPath}:${mount.readOnly ? 'ro' : 'rw'}`);
  }

  // Pass variable names only (`-e NAME`): Docker reads values from its own spawned env, never exposing them in argv.
  for (const key of envKeys) {
    dockerArgs.push('-e', key);
  }

  dockerArgs.push(settings.image, command, ...args);
  return dockerArgs;
}

/**
 * Runs an agent CLI inside a Docker container sandbox, streaming stdout/stderr live and force-removing
 * the container if the run is cancelled or times out.
 */
export async function runInContainerSandbox(
  run: ProcessRun,
  settings: ContainerSandboxSettings,
  options: { runId: string; writable: boolean; extraMounts?: readonly ExtraMount[] },
): Promise<ProcessOutcome> {
  const containerName = sandboxContainerName(options.runId);
  const envKeys = Object.keys(run.env);
  const dockerArgs = dockerSandboxArguments({
    runId: options.runId,
    workDir: run.cwd,
    writable: options.writable,
    envKeys,
    command: run.command,
    args: run.args,
    settings,
    extraMounts: options.extraMounts,
  });

  const forceRemove = () => {
    try {
      spawn(settings.dockerCommand, ['rm', '-f', containerName], { windowsHide: true, stdio: 'ignore' });
    } catch {
      // Container already stopped or docker unavailable.
    }
  };

  run.signal.addEventListener('abort', forceRemove, { once: true });
  try {
    return await runAgentProcess({
      command: settings.dockerCommand,
      args: dockerArgs,
      cwd: run.cwd,
      env: { ...process.env, ...run.env } as Record<string, string>,
      input: run.input,
      signal: run.signal,
      onOutput: run.onOutput,
    });
  } finally {
    run.signal.removeEventListener('abort', forceRemove);
  }
}
