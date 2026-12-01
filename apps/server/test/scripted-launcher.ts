import type { AgentRuntime, RuntimeAccess } from '@trimtab/core';
import type { AgentLauncher, LaunchResult, LaunchSpec } from '../src/runner/agent-launcher.ts';
import type { RoleDefinition } from '../src/runner/roles.ts';

/** A launcher whose agent is a function: it gets the spec, acts with the token, and returns the outcome. */
export class ScriptedLauncher implements AgentLauncher {
  readonly runtime: AgentRuntime;
  readonly enforcesBudget: boolean;
  /** Settable, to stand for a runtime without a key (ADR 0032). */
  access: RuntimeAccess | null = 'api-key';
  readonly launches: LaunchSpec[] = [];
  script: (spec: LaunchSpec) => Promise<Partial<LaunchResult>> = async () => ({ result: 'Done.' });

  /** Claude Code by default, which reports its cost; others report tokens only (ADR 0028). */
  constructor(runtime: AgentRuntime = 'claude-code', enforcesBudget = runtime === 'claude-code') {
    this.runtime = runtime;
    this.enforcesBudget = enforcesBudget;
  }

  async launch(spec: LaunchSpec): Promise<LaunchResult> {
    this.launches.push(spec);
    const outcome = await this.script(spec);
    return { ok: true, result: null, error: null, sessionId: null, costUsd: null, turns: null, inputTokens: null, outputTokens: null, ...outcome };
  }
}

/** A role without tools, for tests. */
export function testRole(id: string, extra: Partial<RoleDefinition> = {}): RoleDefinition {
  return { id, description: `Test role ${id}`, instructions: `You are ${id}.`, tools: [], allow: [], workspace: false, runtime: 'claude-code', model: null, ...extra };
}

/** Lets a test hold a scripted agent in the middle of its run. */
export function gate(): { open: () => void; opened: Promise<void> } {
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { open, opened };
}

/** Resolves once the run is stopped, also if it was stopped before the agent got going. */
export function untilStopped(signal: AbortSignal): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
}
