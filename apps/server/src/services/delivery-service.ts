import { ConflictError, isTenantId, PermissionError, type Action, type DeliveryEvent } from '@trimtab/core';
import { deliveries, getCase, recordDelivery, type Pool } from '@trimtab/db';
import { hashToken } from './secrets.ts';

export interface ReleaseFeed {
  repo: string;
  environment: string;
  tokenHash: string;
}

/** One release project per tenant. Pin the CI credential independently of tenant-admin token issuance. */
export function releaseFeeds(raw?: string): Map<string, ReleaseFeed> {
  const feeds = new Map<string, ReleaseFeed>();
  if (raw === undefined) return feeds;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid release feeds');
  for (const [tenant, value] of Object.entries(parsed)) {
    if (!isTenantId(tenant) || !value || typeof value.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(value.repo) ||
        typeof value.environment !== 'string' || !/^[\w.-]{1,60}$/.test(value.environment) ||
        typeof value.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.tokenHash)) throw new Error('Invalid release feed for ' + tenant);
    feeds.set(tenant, { repo: value.repo, environment: value.environment, tokenHash: value.tokenHash });
  }
  return feeds;
}

export class DeliveryService {
  readonly #pool: Pool;
  readonly #feed?: ReleaseFeed;

  constructor(pool: Pool, feed?: ReleaseFeed) {
    this.#pool = pool;
    this.#feed = feed;
  }

  async history(caseId: string) {
    await getCase(this.#pool, caseId);
    return { separate: Boolean(this.#feed), events: await deliveries(this.#pool, caseId) };
  }

  async record(caseId: string, event: DeliveryEvent, agentId: string, token: string) {
    const feed = this.#feed;
    if (!feed || feed.tokenHash !== hashToken(token) || feed.repo !== event.repo || feed.environment !== event.environment) {
      throw new PermissionError('This CI credential cannot attest this release');
    }
    if (event.stage !== 'rolled_back' && (event.restoredArtifact || event.incidentId)) throw new ConflictError('Unexpected recovery evidence');
    return recordDelivery(this.#pool, caseId, event, { type: 'agent', id: agentId });
  }

  async assertAllowed(action: Pick<Action, 'caseId' | 'type' | 'agentId' | 'target' | 'payload'> & Partial<Pick<Action, 'decision' | 'status'>>) {
    if (action.type === 'deployment.promote' || action.type === 'deployment.rollback') {
      const current = (await deliveries(this.#pool, action.caseId)).at(-1);
      const rollback = action.type === 'deployment.rollback';
      if (this.#feed?.environment !== 'staging' || current?.environment !== 'staging' || current.repo !== this.#feed.repo ||
          current.stage !== (rollback ? 'failed' : 'tested') || action.target.artifact !== current.artifact ||
          action.target.environment !== 'staging' || action.target.commit !== current.commit || action.target.repo !== current.repo ||
          Object.keys(action.payload).length || Object.keys(action.target).length !== 4) {
        throw new ConflictError('Only the exact staging artifact and commit may be promoted or recovered');
      }
      if (action.status === 'executing' && action.decision?.by.type !== 'human') {
        throw new PermissionError('A person must authorize staging changes');
      }
      return;
    }
    if (!this.#feed) return;
    if (!['issue.close', 'ticket.close', 'mail.send'].includes(action.type)) return;
    if (action.type === 'mail.send' && action.agentId === 'clarifier') return;
    if ((await deliveries(this.#pool, action.caseId)).at(-1)?.stage !== 'delivered') {
      throw new ConflictError('Wait for verified delivery before reporting back or closing the ticket');
    }
  }
}
