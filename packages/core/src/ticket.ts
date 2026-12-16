import type { Action, TicketSnapshot } from './domain.ts';
import type { JsonObject } from './canonical-json.ts';
import { redactSensitiveText } from './guardrails.ts';

// Bare millisecond timestamps sometimes pass a card checksum and are redacted in execution receipts.
const versionId = /^v[0-9]{1,20}$/;

function statusName(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim() && value.length <= 100 && redactSensitiveText(value) === value;
}

export function ticketSnapshot(value: JsonObject): TicketSnapshot | null {
  const { taskId, listId, requestRevision, version, status, terminal, closeStatus } = value;
  if (value.simulated || typeof taskId !== 'string' || !/^[a-zA-Z0-9]{1,100}$/.test(taskId) ||
      typeof listId !== 'string' || !/^[0-9]{1,32}$/.test(listId) ||
      typeof requestRevision !== 'number' || !Number.isSafeInteger(requestRevision) ||
      requestRevision < 1 || requestRevision > 2147483646 ||
      typeof version !== 'string' || !versionId.test(version) ||
      !statusName(status) || typeof terminal !== 'boolean' || !(closeStatus === null || statusName(closeStatus))) return null;
  return { taskId, listId, requestRevision, version, status, terminal, closeStatus };
}

export function confirmedClosure(action: Action, result: JsonObject) {
  const snapshot = ticketSnapshot(result);
  const target = action.target;
  return snapshot?.terminal && snapshot.taskId === target.taskId && snapshot.listId === target.listId &&
    snapshot.requestRevision === target.requestRevision && snapshot.status === target.closeStatus &&
    snapshot.closeStatus === target.closeStatus ? snapshot : null;
}

export function answeredFeature(reply: Action) {
  return reply.agentId === 'triage' && reply.payload.kind === 'feature' && reply.payload.outcome === 'already_implemented' &&
    reply.payload.assign === false && typeof reply.payload.sourceVersion === 'string' && versionId.test(reply.payload.sourceVersion) &&
    typeof reply.payload.comment === 'string' && !!reply.payload.comment.trim();
}
