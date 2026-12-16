import { isDockerSlots, type DockerSlots, type DockerStagingConnector } from '@trimtab/connectors';
import { ConflictError, DOCKER_STAGING, isTenantId, PermissionError, type Action, type DeliveryEvent } from '@trimtab/core';
import { deliveries, deliveryHistory, linkedDeliveryIncident, recordDelivery, type Pool } from '@trimtab/db';
import { hashToken } from './secrets.ts';

export interface ReleaseFeed {
  repo: string;
  environment: string;
  tokenHash: string;
  docker?: DockerSlots;
}

/** One release project per tenant. Pin the CI credential independently of tenant-admin token issuance. */
export function releaseFeeds(raw?: string): Map<string, ReleaseFeed> {
  const feeds = new Map<string, ReleaseFeed>();
  const containers = new Set<string>();
  if (raw === undefined) return feeds;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Invalid release feeds');
  for (const [tenant, value] of Object.entries(parsed)) {
    if (!isTenantId(tenant) || !value || typeof value.repo !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(value.repo) ||
        typeof value.environment !== 'string' || !/^[\w.-]{1,60}$/.test(value.environment) ||
        typeof value.tokenHash !== 'string' || !/^[a-f0-9]{64}$/.test(value.tokenHash)) throw new Error('Invalid release feed for ' + tenant);
    const docker: unknown = value.docker;
    if (docker !== undefined) {
      if (value.environment !== 'staging' || !isDockerSlots(docker) || containers.has(docker.baseline) || containers.has(docker.candidate)) {
        throw new Error('Invalid or shared Docker staging slots for ' + tenant);
      }
      containers.add(docker.baseline);
      containers.add(docker.candidate);
    }
    feeds.set(tenant, { repo: value.repo, environment: value.environment, tokenHash: value.tokenHash, ...(docker && { docker }) });
  }
  return feeds;
}

export class DeliveryService {
  readonly #pool: Pool;
  readonly #feed?: ReleaseFeed;
  readonly #staging?: DockerStagingConnector;

  constructor(pool: Pool, feed?: ReleaseFeed, staging?: DockerStagingConnector) {
    this.#pool = pool;
    this.#feed = feed;
    this.#staging = staging;
  }

  history(caseId: string) {
    return deliveryHistory(this.#pool, caseId, this.#feed?.repo);
  }

  async record(caseId: string, event: DeliveryEvent, agentId: string, token: string) {
    const feed = this.#feed;
    if (!feed || feed.tokenHash !== hashToken(token) || feed.repo !== event.repo || feed.environment !== event.environment) {
      throw new PermissionError('This CI credential cannot attest this release');
    }
    if (event.stage !== 'rolled_back' && (event.restoredArtifact || event.incidentId)) throw new ConflictError('Unexpected recovery evidence');
    const actor = { type: 'agent', id: agentId } as const;
    const staging = this.#staging;
    if (!staging) return recordDelivery(this.#pool, caseId, event, actor);
    if (event.stage !== 'tested' && event.stage !== 'delivered' && event.stage !== 'failed') {
      throw new ConflictError('Only the Docker connector can attest deployment, health and recovery');
    }
    // A replay of the tested receipt must work even after the slots have switched.
    const tested = (await deliveries(this.#pool, caseId))[0];
    if (tested && tested.deploymentId !== staging.deploymentId) throw new ConflictError('The enrolled staging slots changed');
    if (!tested && event.stage !== 'tested') throw new ConflictError('Tested release required');
    const previousArtifact = tested?.previousArtifact ?? await staging.prepare(event.artifact);
    return recordDelivery(this.#pool, caseId, {
      ...event, provider: DOCKER_STAGING, deploymentId: staging.deploymentId, previousArtifact,
    }, actor);
  }

  async assertAllowed(action: Pick<Action, 'caseId' | 'type' | 'agentId' | 'target' | 'payload'> & Partial<Pick<Action, 'decision' | 'status'>>) {
    if (action.type === 'deployment.promote' || action.type === 'deployment.rollback') {
      const current = (await deliveries(this.#pool, action.caseId)).at(-1);
      const rollback = action.type === 'deployment.rollback';
      const staging = this.#staging;
      if (this.#feed?.environment !== 'staging' || current?.environment !== 'staging' || current.repo !== this.#feed.repo ||
          current.stage !== (rollback ? 'failed' : 'tested') || action.target.artifact !== current.artifact ||
          action.target.environment !== 'staging' || action.target.commit !== current.commit || action.target.repo !== current.repo ||
          staging?.deploymentId !== current.deploymentId || Object.keys(action.payload).length ||
          Object.keys(action.target).length !== (staging ? (rollback ? 6 : 5) : 4)) {
        throw new ConflictError('Only the exact staging artifact and commit may be promoted or recovered');
      }
      if (staging && (!current.previousArtifact || current.previousArtifact !== (rollback ? action.target.restoredArtifact : action.target.previousArtifact))) {
        throw new ConflictError('The approved baseline must match the previous staging image');
      }
      if (staging && rollback && (typeof action.target.incidentId !== 'string' ||
          !await linkedDeliveryIncident(this.#pool, action.caseId, action.target.incidentId))) {
        throw new ConflictError('Staging recovery requires an incident linked to this case');
      }
      if (action.status === 'executing' && action.decision?.by.type !== 'human') {
        throw new PermissionError('A person must authorize staging changes');
      }
      return;
    }
    if (!this.#feed) return;
    if (!['issue.close', 'ticket.close', 'clickup.triage.close', 'mail.send'].includes(action.type)) return;
    if (action.type === 'mail.send' && action.agentId === 'clarifier') return;
    if ((await deliveries(this.#pool, action.caseId)).at(-1)?.stage !== 'delivered') {
      throw new ConflictError('Wait for verified delivery before reporting back or closing the ticket');
    }
  }
}
