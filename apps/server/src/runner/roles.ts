import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { AGENT_RUNTIMES, isActorId, isAgentRuntime, isSandboxMode, ValidationError, type AgentRuntime, type SandboxMode } from '@trimtab/core';
import { parse } from 'yaml';

/**
 * A role an agent plays (ADR 0010): `agents/roles/<id>.md`, YAML front matter followed by the
 * instructions. The id is the agent's id. What the role may do outside its machine comes from the
 * policy, not from here; this file only shapes the agent's own tools.
 */
export interface RoleDefinition {
  id: string;
  description: string;
  /** Appended to Claude Code's system prompt; other runtimes get it ahead of the task. */
  instructions: string;
  /**
   * Tools the role has, in Claude Code's names, e.g. `Read`, `Edit`, `Bash`. None by default. Other
   * runtimes map them to their own (ADR 0028).
   */
  tools: string[];
  /** Permission rules for those tools, e.g. `Edit` or `Bash(git commit:*)`; everything else is denied. */
  allow: string[];
  /** Whether the role works in its own worktree of a repository (roles that write code). */
  workspace: boolean;
  /** Optional per-role sandbox override (`host` or `container`, ADR 0036); null inherits tenant setting. */
  sandbox?: SandboxMode | null;
  /** Optional container image override when running inside a Docker sandbox. */
  sandboxImage?: string | null;
  /** What it runs on unless an admin assigned it another (ADR 0028); Claude Code if absent. */
  runtime: AgentRuntime;
  /** A model name or alias for that runtime; the runtime's default if absent. */
  model: string | null;
}

const FRONT_MATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;
const KNOWN_KEYS = new Set(['description', 'tools', 'allow', 'workspace', 'runtime', 'model', 'sandbox', 'sandboxImage']);

function stringList(value: unknown, key: string, id: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string' || item.trim() === '')) {
    throw new ValidationError(`Role ${id}: ${key} must be a list of names`);
  }
  return value as string[];
}

export function parseRole(id: string, text: string): RoleDefinition {
  if (!isActorId(id)) throw new ValidationError(`Role file name "${id}" is not a valid agent id`);
  const match = FRONT_MATTER.exec(text);
  if (!match) throw new ValidationError(`Role ${id}: the file must start with front matter between --- lines`);
  const meta: unknown = parse(match[1] ?? '') ?? {};
  if (typeof meta !== 'object' || Array.isArray(meta) || meta === null) throw new ValidationError(`Role ${id}: front matter must be a mapping`);
  const fields = meta as Record<string, unknown>;
  const unknown = Object.keys(fields).filter((key) => !KNOWN_KEYS.has(key));
  if (unknown.length > 0) throw new ValidationError(`Role ${id}: unknown field ${unknown.join(', ')}`);
  if (typeof fields.description !== 'string' || fields.description.trim() === '') throw new ValidationError(`Role ${id}: description is required`);
  if (fields.workspace !== undefined && typeof fields.workspace !== 'boolean') {
    throw new ValidationError(`Role ${id}: workspace must be true or false`);
  }
  if (fields.model !== undefined && typeof fields.model !== 'string') throw new ValidationError(`Role ${id}: model must be a string`);
  if (fields.runtime !== undefined && (typeof fields.runtime !== 'string' || !isAgentRuntime(fields.runtime))) {
    throw new ValidationError(`Role ${id}: runtime must be one of ${AGENT_RUNTIMES.join(', ')}`);
  }
  if (fields.sandbox !== undefined && (typeof fields.sandbox !== 'string' || !isSandboxMode(fields.sandbox))) {
    throw new ValidationError(`Role ${id}: sandbox must be "host" or "container"`);
  }
  if (fields.sandboxImage !== undefined && (typeof fields.sandboxImage !== 'string' || fields.sandboxImage.trim() === '')) {
    throw new ValidationError(`Role ${id}: sandboxImage must be a non-empty image name`);
  }
  const instructions = (match[2] ?? '').trim();
  if (instructions === '') throw new ValidationError(`Role ${id}: instructions are missing after the front matter`);
  return {
    id,
    description: fields.description.trim(),
    instructions,
    tools: stringList(fields.tools, 'tools', id),
    allow: stringList(fields.allow, 'allow', id),
    workspace: fields.workspace === true,
    sandbox: typeof fields.sandbox === 'string' && isSandboxMode(fields.sandbox) ? fields.sandbox : null,
    sandboxImage: typeof fields.sandboxImage === 'string' ? fields.sandboxImage.trim() : null,
    runtime: typeof fields.runtime === 'string' && isAgentRuntime(fields.runtime) ? fields.runtime : 'claude-code',
    model: typeof fields.model === 'string' ? fields.model : null,
  };
}

/** The text of every `*.md` in the directory, by id; none if the directory doesn't exist. */
export async function readRoleFiles(dir: string): Promise<Map<string, string>> {
  if (!existsSync(dir)) return new Map();
  const files = (await readdir(dir)).filter((file) => file.endsWith('.md')).sort();
  const texts = new Map<string, string>();
  for (const file of files) texts.set(basename(file, '.md'), await readFile(join(dir, file), 'utf8'));
  return texts;
}

/**
 * Every `*.md` in the directory, by id, with the roles set in the console (ADR 0031) replacing files
 * of the same id. An invalid one stops the server: a broken role should not go unnoticed.
 */
export async function loadRoles(dir: string, fromConsole: ReadonlyMap<string, string> = new Map()): Promise<Map<string, RoleDefinition>> {
  const texts = new Map([...(await readRoleFiles(dir)), ...fromConsole]);
  const roles = new Map<string, RoleDefinition>();
  for (const id of [...texts.keys()].sort()) roles.set(id, parseRole(id, texts.get(id) ?? ''));
  return roles;
}
