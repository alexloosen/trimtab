import type { WorkerCommand, WorkerReceipt } from '@trimtab/core';

/**
 * Worker-side adapter for a source with atomic conditional DELETE and durable idempotency keys.
 * The reporter resolves its own lock endpoint locally. No proposal or receipt may redirect the call.
 */
export async function releaseVersionedLock(
  binding: { runId: string; label: string; endpoint: URL },
  command: WorkerCommand,
): Promise<WorkerReceipt> {
  if (command.kind !== 'release_lock' || command.state !== 'acknowledged') {
    throw new Error('Collect the acknowledged repair before attempting the source change.');
  }
  if (binding.runId !== command.runId || binding.label !== command.label ||
      !Number.isSafeInteger(command.version) || command.version < 1) {
    throw new Error('The lock does not belong to this attempt.');
  }
  const { actionId, version } = command;
  const response = await fetch(binding.endpoint, {
    method: 'DELETE', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { 'If-Match': '"' + version + '"', 'Idempotency-Key': actionId },
  });
  await response.body?.cancel();
  if (response.status === 412) return { actionId, status: 'declined' };
  if (response.status === 204) return { actionId, status: 'confirmed' };
  throw new Error('Lock outcome unknown. Verify the source receipt before reporting an outcome.');
}
