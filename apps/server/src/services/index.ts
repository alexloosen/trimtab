import type { Pool } from '@trimtab/db';
import type { Policy } from '@trimtab/policy';
import { ActionService } from './action-service.ts';
import { AuditService } from './audit-service.ts';
import { CaseService } from './case-service.ts';

export * from './action-service.ts';
export * from './audit-service.ts';
export * from './case-service.ts';

/** Everything the adapters (REST routes, CLI, MCP) need. */
export interface Services {
  cases: CaseService;
  actions: ActionService;
  audit: AuditService;
}

export function createServices(pool: Pool, policy: Policy): Services {
  return {
    cases: new CaseService(pool),
    actions: new ActionService(pool, policy),
    audit: new AuditService(pool),
  };
}
