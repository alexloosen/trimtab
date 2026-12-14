import type { Action } from '@trimtab/core';
import {
  claimFollowup, dueFollowups, finishFollowup, getAction,
  type Followup, type FollowupOutcome, type Pool,
} from '@trimtab/db';

/** A retry can only deliver its own notice or rebuild local evidence. It never invokes an action. */
export async function deliverFollowups(
  pool: Pool,
  kinds: Followup['kind'][],
  deliver: (action: Action, task: Followup) => Promise<Exclude<FollowupOutcome, 'failed'>>,
  onError: (error: unknown) => void,
  actionId?: string,
) {
  for (const job of await dueFollowups(pool, kinds, actionId)) {
    const task = await claimFollowup(pool, job, !!actionId);
    if (!task) continue;
    let outcome: FollowupOutcome;
    try {
      const current = await getAction(pool, task.id);
      outcome = current.revision === task.revision ? await deliver(current, task) : 'obsolete';
    } catch (error) {
      await finishFollowup(pool, task, 'failed');
      onError(error);
      continue;
    }
    // If acknowledgement fails, leave the lease intact for crash recovery.
    await finishFollowup(pool, task, outcome);
  }
}
