import type { Pool } from '@trimtab/db';
import type { Policy } from '@trimtab/policy';
import { ActionService } from './action-service.ts';
import { AgentService } from './agent-service.ts';
import { AuditService } from './audit-service.ts';
import { AuthService, type AuthOptions } from './auth-service.ts';
import { CaseService } from './case-service.ts';
import { UserService } from './user-service.ts';

export * from './action-service.ts';
export * from './agent-service.ts';
export * from './audit-service.ts';
export * from './auth-service.ts';
export * from './case-service.ts';
export * from './user-service.ts';

/** Everything the adapters (REST routes, CLI, MCP) need. */
export interface Services {
  agents: AgentService;
  users: UserService;
  auth: AuthService;
  cases: CaseService;
  actions: ActionService;
  audit: AuditService;
}

export const DEFAULT_AUTH_OPTIONS: AuthOptions = { sessionHours: 12 };

export function createServices(pool: Pool, policy: Policy, auth: AuthOptions = DEFAULT_AUTH_OPTIONS): Services {
  return {
    agents: new AgentService(pool),
    users: new UserService(pool),
    auth: new AuthService(pool, auth),
    cases: new CaseService(pool),
    actions: new ActionService(pool, policy),
    audit: new AuditService(pool),
  };
}
