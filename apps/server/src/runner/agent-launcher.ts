import type { RoleDefinition } from './roles.ts';

/** Everything a launcher needs to run an agent once (ADR 0010). */
export interface LaunchSpec {
  runId: string;
  role: RoleDefinition;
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
}

/** How a run ended, as far as the agent process can tell. */
export interface LaunchResult {
  ok: boolean;
  /** The agent's final answer. */
  result: string | null;
  error: string | null;
  sessionId: string | null;
  costUsd: number | null;
  turns: number | null;
}

/**
 * Starts an agent process and waits for it (a strategy: Claude Code today, the Agent SDK or another
 * agent later). Must return, or reject, once the signal aborts.
 */
export interface AgentLauncher {
  launch(spec: LaunchSpec): Promise<LaunchResult>;
}
