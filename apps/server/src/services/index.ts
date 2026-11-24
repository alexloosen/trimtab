import { defaultCatalog, type ConnectorCatalog } from '@trimtab/connectors';
import type { Pool } from '@trimtab/db';
import type { Policy } from '@trimtab/policy';
import { ActionService } from './action-service.ts';
import { AgentService } from './agent-service.ts';
import { MemoryAnchorSink, type AnchorSink } from './anchor-sinks.ts';
import { AuditService, DEFAULT_ANCHORING_OPTIONS, type AnchoringOptions } from './audit-service.ts';
import { AuthService, type AuthOptions } from './auth-service.ts';
import { CaseService } from './case-service.ts';
import { DEFAULT_EXECUTION_OPTIONS, ExecutionService, type ExecutionOptions } from './execution-service.ts';
import { MessageService } from './message-service.ts';
import { UserService } from './user-service.ts';

export * from './action-service.ts';
export * from './anchor-sinks.ts';
export * from './agent-service.ts';
export * from './audit-service.ts';
export * from './auth-service.ts';
export * from './case-service.ts';
export * from './execution-service.ts';
export * from './message-service.ts';
export * from './user-service.ts';

/** Everything the adapters (REST routes, CLI, MCP) need. */
export interface Services {
  agents: AgentService;
  users: UserService;
  auth: AuthService;
  cases: CaseService;
  messages: MessageService;
  actions: ActionService;
  execution: ExecutionService;
  audit: AuditService;
}

export interface ServiceOptions {
  auth: AuthOptions;
  /** The connectors that carry out actions; everything simulated by default. */
  catalog: ConnectorCatalog;
  execution: ExecutionOptions;
  /** Where audit anchors are kept. In memory by default, which keeps nothing across restarts. */
  anchors: AnchorSink;
  anchoring: AnchoringOptions;
}

export const DEFAULT_AUTH_OPTIONS: AuthOptions = { sessionHours: 12 };

export function createServices(pool: Pool, policy: Policy, options: Partial<ServiceOptions> = {}): Services {
  const catalog = options.catalog ?? defaultCatalog();
  const execution = new ExecutionService(pool, catalog, options.execution ?? DEFAULT_EXECUTION_OPTIONS);
  return {
    agents: new AgentService(pool),
    users: new UserService(pool),
    auth: new AuthService(pool, options.auth ?? DEFAULT_AUTH_OPTIONS),
    cases: new CaseService(pool),
    messages: new MessageService(pool),
    // Approvals kick the executor; it only acts if its loop was started (see buildApp's runBackgroundJobs).
    actions: new ActionService(pool, policy, catalog, () => execution.kick()),
    execution,
    audit: new AuditService(pool, options.anchors ?? new MemoryAnchorSink(), options.anchoring ?? DEFAULT_ANCHORING_OPTIONS),
  };
}
