import type { AgentRuntime, RuntimeAccess } from '@trimtab/core';
import type { ContainerSandboxSettings } from './container-sandbox.ts';
import type { RoleDefinition } from './roles.ts';

/** Everything a launcher needs to run an agent once (ADR 0010). */
export interface LaunchSpec {
  runId: string;
  role: RoleDefinition;
  /** The model the run was requested with (ADR 0028); null for the runtime's default. */
  model: string | null;
  /** The run's task, framed with the case: sent as the first user message. */
  prompt: string;
  /** Trimtab's MCP endpoint. */
  mcpUrl: string;
  /** The run token. Launchers pass it in the environment only, never as an argument or in a file. */
  token: string;
  /** Where the agent works: its worktree for roles that write code, an empty directory otherwise. */
  workDir: string;
  /** For commits in the worktree: who the agent is. */
  author: { name: string; email: string };
  /** Aborted on timeout or when a person cancels the run. */
  signal: AbortSignal;
  /** What the policy's cost budgets leave for this run (ADR 0016); null if they set no limit. */
  maxBudgetUsd: number | null;
  /** Optional live stream callback invoked as the agent writes stdout/stderr. */
  onOutput?: (stream: 'stdout' | 'stderr', chunk: string) => void;
  /** When set, the launcher runs the agent CLI inside an isolated Docker container (ADR 0036). */
  sandbox?: ContainerSandboxSettings | null;
}

/** How a run ended, as far as the agent process can tell. */
export interface LaunchResult {
  ok: boolean;
  /** The agent's final answer. */
  result: string | null;
  error: string | null;
  sessionId: string | null;
  /** Null where the runtime reports no price (ADR 0028); Trimtab then works it out from tokens. */
  costUsd: number | null;
  turns: number | null;
  inputTokens: number | null;
  /** Subset of inputTokens served from cache, when the runtime reports it. */
  cachedInputTokens?: number;
  outputTokens: number | null;
}

/**
 * Starts an agent process and waits for it (a strategy per runtime: Claude Code, Codex CLI, Gemini
 * CLI; ADR 0028). Must return, or reject, once the signal aborts.
 */
export interface AgentLauncher {
  readonly runtime: AgentRuntime;
  /**
   * Whether the runtime stops a run itself at `maxBudgetUsd` and reports what it cost. Where it
   * doesn't, cost budgets are checked between runs only, from tokens and the assignment's pricing.
   */
  readonly enforcesBudget: boolean;
  /** How it authenticates here (ADR 0032); null if it can't, and then it is offered for no role. */
  readonly access: RuntimeAccess | null;
  launch(spec: LaunchSpec): Promise<LaunchResult>;
}

/** The result of a run that ended before it could report anything. */
export function failedLaunch(error: string): LaunchResult {
  return { ok: false, result: null, error, sessionId: null, costUsd: null, turns: null, inputTokens: null, outputTokens: null };
}
