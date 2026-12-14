import {
  acceptsDeliveryStage, canonicalize, ConflictError, DOCKER_STAGING, EXECUTOR, NotFoundError,
  type Action, type Actor, type DeliveryEvent, type JsonObject,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { withTransaction, type Pool, type PoolClient } from './pool.ts';
import { caseDelivery, releaseFields, type ReleaseRow } from './release-status.ts';

export async function deliveryHistory(pool: Pool, caseId: string, releaseRepo?: string) {
  const result = await pool.query<ReleaseRow>(`SELECT ${releaseFields} FROM cases c WHERE c.id = $1`, [caseId, releaseRepo]);
  const row = result.rows[0];
  if (!row) throw new NotFoundError('Case', caseId);
  return caseDelivery(row, releaseRepo);
}

export async function deliveries(pool: Pool | PoolClient, caseId: string): Promise<DeliveryEvent[]> {
  const events = await pool.query<{ evidence: DeliveryEvent }>(
    'SELECT evidence FROM delivery_events WHERE case_id = $1 ORDER BY seq', [caseId],
  );
  return events.rows.map(row => row.evidence);
}

export async function linkedDeliveryIncident(pool: Pool | PoolClient, caseId: string, incidentId: string) {
  const link = await pool.query(
    "SELECT 1 FROM incident_links WHERE incident_id=$1 AND subject_type='case' AND subject_id=$2", [incidentId, caseId],
  );
  return Boolean(link.rowCount);
}

async function appendStage(client: PoolClient, caseId: string, event: DeliveryEvent, actor: Actor) {
  await client.query('INSERT INTO delivery_events(case_id,stage,evidence) VALUES ($1,$2,$3)', [caseId, event.stage, event]);
  await appendAudit(client, {
    actor, eventType: 'delivery.' + event.stage, subject: { type: 'delivery', id: event.artifact }, caseId, payload: { ...event },
  });
}

/** Record the actual slot switch and probe in the same transaction as the executor receipt. */
export async function recordDockerDelivery(client: PoolClient, action: Action, result: JsonObject) {
  const { caseId, target } = action;
  await client.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE', [caseId]);
  const current = (await deliveries(client, caseId)).at(-1);
  const { health } = result;
  if (current?.provider !== DOCKER_STAGING || current.deploymentId !== result.deploymentId || current.artifact !== target.artifact ||
      current.repo !== target.repo || current.environment !== 'staging' || current.commit !== target.commit ||
      action.decision?.by.type !== 'human' || (health !== 'healthy' && health !== 'unhealthy')) {
    throw new ConflictError('Staging receipt does not match the authorized release');
  }
  const receipt = { ...current, actionId: action.id, approvedBy: action.decision.by.id };
  if (action.type === 'deployment.promote' && current.stage === 'tested' && result.artifact === current.artifact &&
      current.previousArtifact === target.previousArtifact) {
    await appendStage(client, caseId, { ...receipt, stage: 'deployed' }, EXECUTOR);
    await appendStage(client, caseId, { ...receipt, stage: health === 'healthy' ? 'verified' : 'failed', health }, EXECUTOR);
    return;
  }
  const { incidentId, restoredArtifact } = target;
  if (action.type !== 'deployment.rollback' || current.stage !== 'failed' || health !== 'healthy' ||
      typeof restoredArtifact !== 'string' || restoredArtifact !== current.previousArtifact || result.artifact !== restoredArtifact ||
      typeof incidentId !== 'string' || !await linkedDeliveryIncident(client, caseId, incidentId)) {
    throw new ConflictError('Recovery must restore the approved image for a linked incident');
  }
  await appendStage(client, caseId, { ...receipt, stage: 'rolled_back', restoredArtifact, incidentId, health }, EXECUTOR);
}

/** One release per case. Replays are harmless and later steps cannot overtake preceding evidence. */
export async function recordDelivery(pool: Pool, caseId: string, event: DeliveryEvent, actor: Actor) {
  return withTransaction(pool, async client => {
    const merged = await client.query(
      `SELECT 1 FROM pull_requests WHERE case_id=$1 AND repo=$2 AND number=$3 AND state='merged' AND head_sha=$4 FOR UPDATE`,
      [caseId, event.repo, event.pr, event.commit],
    );
    if (!merged.rowCount) throw new ConflictError('No matching merged PR and source commit for this case');
    await client.query('SELECT id FROM cases WHERE id=$1 FOR UPDATE', [caseId]);
    const history = await deliveries(client, caseId);
    const duplicate = history.find(item => item.stage === event.stage);
    if (duplicate && canonicalize({ ...duplicate }) === canonicalize({ ...event })) return { recorded: false };
    const previous = history.at(-1);
    if (previous && (previous.repo !== event.repo || previous.pr !== event.pr || previous.commit !== event.commit ||
        previous.environment !== event.environment || previous.artifact !== event.artifact ||
        previous.deploymentId !== event.deploymentId || previous.previousArtifact !== event.previousArtifact)) {
      throw new ConflictError('Delivery evidence changed release identity');
    }
    if (!acceptsDeliveryStage(previous?.stage, event.stage)) throw new ConflictError('Delivery stage is out of order or blocked');
    if (event.stage === 'rolled_back') {
      if (!event.incidentId || !await linkedDeliveryIncident(client, caseId, event.incidentId) ||
          !event.restoredArtifact || event.restoredArtifact === event.artifact) {
        throw new ConflictError('Rollback requires a linked incident and a distinct restored artifact');
      }
    }
    await appendStage(client, caseId, event, actor);
    return { recorded: true };
  });
}
