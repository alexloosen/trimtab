import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  AGENT_RUNTIMES,
  isModelName,
  MODEL_PRESETS,
  type AgentRuntime,
  type DiscoveredModel,
  type ModelCatalogSource,
  type RuntimeModelCatalog,
} from '@trimtab/core';
import { resolveProgram } from './agent-process.ts';

const execFileAsync = promisify(execFile);

export interface RuntimeModelSource {
  apiKey: string | null;
  command: string;
  commandArgs: string[];
}

export interface ModelDiscoveryDeps {
  fetch?: typeof fetch;
  execCli?: (command: string, args: string[]) => Promise<string>;
  now?: () => number;
  ttlMs?: number;
}

const DEFAULT_TTL_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 6_000;

const CLAUDE_ALIASES: readonly DiscoveredModel[] = [
  { id: 'opus', label: 'Claude Opus, latest', source: 'preset', alias: true },
  { id: 'sonnet', label: 'Claude Sonnet, latest', source: 'preset', alias: true },
  { id: 'haiku', label: 'Claude Haiku, latest (fast, low cost)', source: 'preset', alias: true },
];

const GEMINI_ALIASES: readonly DiscoveredModel[] = [
  { id: 'auto', label: 'Auto (Gemini CLI picks per request)', source: 'preset', alias: true },
  { id: 'pro', label: 'Gemini Pro, latest', source: 'preset', alias: true },
  { id: 'flash', label: 'Gemini Flash, latest', source: 'preset', alias: true },
  { id: 'flash-lite', label: 'Gemini Flash-Lite, latest', source: 'preset', alias: true },
];

const OPENAI_INCLUDE = /^(gpt-|o[1-9]|codex|chatgpt-)/i;
const OPENAI_EXCLUDE = /(embedding|whisper|tts|dall-e|moderation|realtime|audio|transcribe|image|search|instruct|babbage|davinci|sora)/i;

function presetsFor(runtime: AgentRuntime): DiscoveredModel[] {
  return MODEL_PRESETS[runtime].map((preset) => ({
    id: preset.id,
    label: preset.label,
    source: 'preset',
    alias: ['opus', 'sonnet', 'haiku', 'auto', 'pro', 'flash', 'flash-lite'].includes(preset.id),
  }));
}

function dedupeModels(models: readonly DiscoveredModel[]): DiscoveredModel[] {
  const seen = new Set<string>();
  const out: DiscoveredModel[] = [];
  for (const model of models) {
    if (!model.id || !isModelName(model.id) || seen.has(model.id)) continue;
    seen.add(model.id);
    out.push(model);
  }
  return out;
}

/**
 * Parses `gemini --list-models` output into selectable models, keeping CLI aliases and concrete
 * model IDs reported by the installed Gemini CLI binary.
 */
export function parseGeminiListModels(output: string): DiscoveredModel[] {
  const lines = output.split(/\r?\n/);
  const models: DiscoveredModel[] = [];
  let current: DiscoveredModel | null = null;
  for (const rawLine of lines) {
    const line = rawLine.trimEnd();
    if (!line || line.startsWith('Available Gemini Models')) continue;
    if (!line.startsWith(' ') && !line.startsWith('\t')) {
      const match = /^([A-Za-z0-9._:/@-]+)(?:\s+\(([^)]+)\))?$/.exec(line.trim());
      if (match) {
        const id = match[1]!;
        const paren = match[2]?.trim();
        const label = paren && paren !== id ? `${paren} (${id})` : id;
        current = { id, label, source: 'cli', alias: id === 'auto' || id === 'pro' || id === 'flash' || id === 'flash-lite', description: null };
        models.push(current);
      } else {
        current = null;
      }
      continue;
    }
    if (current) {
      const desc = /^\s+Description:\s+(.+)$/.exec(line);
      if (desc) current.description = desc[1]!.trim();
    }
  }
  return dedupeModels(models);
}

async function defaultExecCli(command: string, args: string[]): Promise<string> {
  const program = resolveProgram(command, args);
  const { stdout } = await execFileAsync(program.command, program.args, {
    timeout: FETCH_TIMEOUT_MS,
    maxBuffer: 512 * 1024,
    windowsHide: true,
  });
  return stdout;
}

async function fetchAnthropicModels(apiKey: string, fetchImpl: typeof fetch): Promise<DiscoveredModel[]> {
  const response = await fetchImpl('https://api.anthropic.com/v1/models?limit=100', {
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Anthropic models API returned ${response.status}`);
  const data = (await response.json()) as { data?: { id?: string; display_name?: string }[] };
  const live = (data.data ?? [])
    .filter((item): item is { id: string; display_name?: string } => typeof item.id === 'string' && item.id.length > 0)
    .map((item): DiscoveredModel => ({
      id: item.id,
      label: item.display_name?.trim() || item.id,
      source: 'api',
    }));
  return dedupeModels([...CLAUDE_ALIASES, ...live]);
}

async function fetchOpenAiModels(apiKey: string, fetchImpl: typeof fetch): Promise<DiscoveredModel[]> {
  const response = await fetchImpl('https://api.openai.com/v1/models', {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`OpenAI models API returned ${response.status}`);
  const data = (await response.json()) as { data?: { id?: string; created?: number }[] };
  const live = (data.data ?? [])
    .filter((item): item is { id: string; created?: number } => typeof item.id === 'string' && OPENAI_INCLUDE.test(item.id) && !OPENAI_EXCLUDE.test(item.id))
    .sort((a, b) => (b.created ?? 0) - (a.created ?? 0) || a.id.localeCompare(b.id))
    .map((item): DiscoveredModel => ({
      id: item.id,
      label: item.id,
      source: 'api',
    }));
  return dedupeModels(live);
}

async function fetchGeminiApiModels(apiKey: string, fetchImpl: typeof fetch): Promise<DiscoveredModel[]> {
  const response = await fetchImpl('https://generativelanguage.googleapis.com/v1beta/models?pageSize=100', {
    headers: { 'x-goog-api-key': apiKey },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Gemini models API returned ${response.status}`);
  const data = (await response.json()) as {
    models?: { name?: string; displayName?: string; description?: string; supportedGenerationMethods?: string[] }[];
  };
  const live = (data.models ?? [])
    .filter((item) => {
      const id = item.name?.replace(/^models\//, '') ?? '';
      return id.startsWith('gemini-') && (item.supportedGenerationMethods?.includes('generateContent') ?? false);
    })
    .map((item): DiscoveredModel => {
      const id = item.name!.replace(/^models\//, '');
      return {
        id,
        label: item.displayName?.trim() || id,
        source: 'api',
        description: item.description?.trim() || null,
      };
    })
    .sort((a, b) => b.id.localeCompare(a.id));
  return dedupeModels([...GEMINI_ALIASES, ...live]);
}

/** Discovers available models for one runtime, degrading gracefully from live API -> CLI -> presets. */
export async function discoverRuntimeModels(
  runtime: AgentRuntime,
  source: RuntimeModelSource | undefined,
  deps: ModelDiscoveryDeps = {},
): Promise<RuntimeModelCatalog> {
  const fetchImpl = deps.fetch ?? fetch;
  const execCli = deps.execCli ?? defaultExecCli;
  const fetchedAt = new Date(deps.now?.() ?? Date.now()).toISOString();
  const apiKey = source?.apiKey?.trim() || null;
  let lastError: string | null = null;

  if (apiKey) {
    try {
      const models =
        runtime === 'claude-code'
          ? await fetchAnthropicModels(apiKey, fetchImpl)
          : runtime === 'codex'
            ? await fetchOpenAiModels(apiKey, fetchImpl)
            : await fetchGeminiApiModels(apiKey, fetchImpl);
      if (models.length > 0) {
        return { runtime, source: 'api', models, fetchedAt, error: null };
      }
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
  }

  // Gemini CLI exposes `--list-models` locally even without a live REST call.
  if (runtime === 'gemini' && source?.command) {
    try {
      const stdout = await execCli(source.command, [...source.commandArgs, '--list-models']);
      const cliModels = parseGeminiListModels(stdout);
      if (cliModels.length > 0) {
        return {
          runtime,
          source: 'cli',
          models: dedupeModels([...GEMINI_ALIASES, ...cliModels]),
          fetchedAt,
          error: lastError,
        };
      }
    } catch (error) {
      lastError = lastError ?? (error instanceof Error ? error.message : String(error));
    }
  }

  return {
    runtime,
    source: 'preset' satisfies ModelCatalogSource,
    models: presetsFor(runtime),
    fetchedAt,
    error: lastError,
  };
}

/** Per-tenant TTL cache over live provider model discovery. */
export class ModelCatalogCache {
  readonly #sources: Partial<Record<AgentRuntime, RuntimeModelSource>>;
  readonly #deps: ModelDiscoveryDeps;
  readonly #ttlMs: number;
  #cached: { expiresAt: number; data: Record<AgentRuntime, RuntimeModelCatalog> } | null = null;

  constructor(sources: Partial<Record<AgentRuntime, RuntimeModelSource>>, deps: ModelDiscoveryDeps = {}) {
    this.#sources = sources;
    this.#deps = deps;
    this.#ttlMs = deps.ttlMs ?? DEFAULT_TTL_MS;
  }

  async all(refresh = false): Promise<Record<AgentRuntime, RuntimeModelCatalog>> {
    const now = this.#deps.now?.() ?? Date.now();
    if (!refresh && this.#cached && now < this.#cached.expiresAt) {
      return this.#cached.data;
    }
    const entries = await Promise.all(
      AGENT_RUNTIMES.map(async (runtime) => [runtime, await discoverRuntimeModels(runtime, this.#sources[runtime], this.#deps)] as const),
    );
    const data = Object.fromEntries(entries) as Record<AgentRuntime, RuntimeModelCatalog>;
    this.#cached = { expiresAt: now + this.#ttlMs, data };
    return data;
  }
}
