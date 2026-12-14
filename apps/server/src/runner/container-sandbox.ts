import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve, join } from 'node:path';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { MAX_ISOLATED_BUNDLE_BYTES } from '@trimtab/connectors';
import { runAgentProcess, type ProcessOutcome, type ProcessRun } from './agent-process.ts';

/** Docker container sandbox settings for isolated agent execution (ADR 0036). */
export interface ContainerSandboxSettings {
  required?: boolean;
  modelUrl?: string;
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

  if (settings.required) {
    const git = join(workDir, '.git');
    if (extraMounts.length || (existsSync(git) && !lstatSync(git).isDirectory())) {
      throw new Error('Isolated jobs require a standalone checkout without additional mounts');
    }
    if (!settings.network || !settings.image.match(/@sha256:[0-9a-f]{64}$/)) throw new Error('Missing isolation settings');
    dockerArgs.push('--user', '1000:1000', '--pull=never', '--log-driver=none', '-e', 'HOME=/tmp');
    // Docker Desktop can present a bind mount as owned by root. Trust only the disposable path.
    dockerArgs.push('-e', 'GIT_CONFIG_COUNT=1', '-e', 'GIT_CONFIG_KEY_0=safe.directory', '-e', 'GIT_CONFIG_VALUE_0=/workspace');
    if (settings.modelUrl) dockerArgs.push('-e', 'TRIMTAB_MODEL_URL=' + settings.modelUrl);
  }
  if (settings.network) {
    dockerArgs.push('--network', settings.network);
  }
  if (!settings.required && settings.network !== 'none') {
    dockerArgs.push('--add-host', `${settings.mcpHostAlias}:host-gateway`);
  }

  dockerArgs.push('-v', `${workDir}:/workspace:${writable ? 'rw' : 'ro'}`, '-w', '/workspace');

  const worktreeGit = settings.required ? null : detectWorktreeGitDir(workDir);
  if (worktreeGit) {
    dockerArgs.push('-v', `${worktreeGit}:${worktreeGit}:${writable ? 'rw' : 'ro'}`);
  }

  for (const mount of extraMounts) {
    dockerArgs.push('-v', `${mount.hostPath}:${mount.containerPath}:${mount.readOnly ? 'ro' : 'rw'}`);
  }

  // Pass variable names only (`-e NAME`): Docker reads values from its own spawned env, never exposing them in argv.
  const scoped = new Set(['TRIMTAB_RUN_TOKEN', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']);
  for (const key of envKeys) {
    if (settings.required && !scoped.has(key)) continue;
    dockerArgs.push('-e', key);
  }

  if (settings.required) dockerArgs.push('--entrypoint', command, settings.image, ...args);
  else dockerArgs.push(settings.image, command, ...args);
  return dockerArgs;
}

const docker = promisify(execFile);
const inspectOptions = { windowsHide: true, timeout: 10_000 };

/** Inspect only network membership. Container inspection must never include environment values. */
async function internalNetwork(settings: ContainerSandboxSettings): Promise<string> {
  const { network, dockerCommand } = settings;
  if (!network || network === 'none') throw new Error('Offline isolated runner cannot reach MCP');
  const { stdout } = await docker(dockerCommand, ['network', 'inspect', '--format', '{{json .}}', network], inspectOptions);
  const info: { Internal: boolean; Driver: string; Id: string; Containers: Record<string, { Name: string }> } = JSON.parse(stdout);
  if (!info.Internal || info.Driver !== 'bridge') throw new Error('Isolated jobs require an internal Docker bridge');
  const peers = Object.entries(info.Containers ?? {}).filter(([, peer]) => !/^trimtab-run-[0-9a-f-]{32}$/.test(peer.Name));
  if (!peers.length) throw new Error('Missing isolated MCP and model gateways');
  const connections = await docker(dockerCommand, [
    'inspect', '--type', 'container', '--format', '{{json .NetworkSettings.Networks}}', ...peers.map(([id]) => id),
  ], inspectOptions);
  const missing = new Set(['trimtab-gateway', 'trimtab-model']);
  for (const [index, line] of connections.stdout.trim().split('\n').entries()) {
    const networks: Record<string, { NetworkID: string; Aliases?: string[] }> = JSON.parse(line);
    const link = networks[network];
    if (!link || link.NetworkID !== info.Id) throw new Error('The isolated network changed during inspection');
    const names = new Set([peers[index]?.[1].Name, ...(link.Aliases ?? [])]);
    const found = [...missing].filter(name => names.has(name));
    if (!found.length) throw new Error('Unexpected peer on the isolated network');
    for (const name of found) missing.delete(name);
  }
  if (missing.size) throw new Error('Missing isolated gateway ' + [...missing].join(', '));
  return info.Id;
}

export async function isolationIssues(settings: ContainerSandboxSettings): Promise<string[]> {
  if (!settings.required) return [];
  const issues: string[] = [];
  if (!settings.modelUrl) issues.push('Set TRIMTAB_ISOLATED_MODEL_URL for the approved model proxy');
  try {
    await docker(settings.dockerCommand, ['image', 'inspect', '--format', '{{.Id}}', settings.image], inspectOptions);
  } catch {
    issues.push('The pinned isolation image or Docker daemon is unavailable');
  }
  try {
    await internalNetwork(settings);
  } catch (error) {
    issues.push(error instanceof Error && !('code' in error) ? error.message : 'Cannot inspect the isolated Docker network');
  }
  return issues;
}

/** The agent controls its .git directory. Only Git inside that job may read it (ADR 0055). */
export async function isolatedBundle(settings: ContainerSandboxSettings, runId: string, base: string, signal: AbortSignal) {
  if (!settings.required || !/^[a-f0-9]{40}$/.test(base)) throw new Error('Missing isolated checkout');
  try {
    const { stdout } = await docker(settings.dockerCommand, [
      'exec', '--user', '1000:1000', '--workdir', '/workspace', sandboxContainerName(runId),
      'git', 'bundle', 'create', '--version=2', '-', 'HEAD', '^' + base,
    ], { windowsHide: true, timeout: 60_000, signal, encoding: 'buffer', maxBuffer: MAX_ISOLATED_BUNDLE_BYTES });
    return stdout;
  } catch (error) {
    throw new Error('Cannot export the active checkout. Commit your changes and keep the Git bundle under 16 MiB.', { cause: error });
  }
}

async function removeStoppedContainer(command: string, name: string) {
  try {
    await docker(command, ['rm', '-f', name], inspectOptions);
  } catch (error) {
    // --rm may already have removed the job. Surface any other cleanup failure.
    if (!(error instanceof Error && error.message.includes('No such container'))) throw error;
  }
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
  const network = settings.required && settings.network !== 'none' ? await internalNetwork(settings) : settings.network;
  if (run.signal.aborted) return { started: false, error: 'Stopped before container startup' };
  const envKeys = Object.keys(run.env);
  const dockerArgs = dockerSandboxArguments({
    runId: options.runId,
    workDir: run.cwd,
    writable: options.writable,
    envKeys,
    command: run.command,
    args: run.args,
    settings: { ...settings, network },
    extraMounts: options.extraMounts,
  });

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
    if (run.signal.aborted) await removeStoppedContainer(settings.dockerCommand, containerName);
  }
}
