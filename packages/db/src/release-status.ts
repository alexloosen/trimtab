import type { CaseDelivery, DeliveryEvent } from '@trimtab/core';

/** A tracked PR (p) can have a real executor receipt before the watcher sees its merge. */
export const confirmedMerge = `(p.state = 'merged' OR EXISTS (
  SELECT 1 FROM actions m
   WHERE m.case_id = p.case_id AND m.status = 'executed' AND m.execution_mode = 'real'
     AND m.target->>'repo' = p.repo AND m.target->>'pr' = p.number::text
     AND CASE m.type
       WHEN 'pr.merge' THEN m.execution_result->>'sha'
       WHEN 'github.pr.merge' THEN m.execution_result->>'mergeCommit'
     END ~ '^[0-9a-f]{40}([0-9a-f]{24})?$'
))`;

export interface ReleaseRow {
  merged: CaseDelivery['merged'] | null;
  events: DeliveryEvent[];
}

/** Both case reads bind the configured release repository as $2. */
export const releaseFields = `
  (SELECT json_build_object('repo', p.repo, 'number', p.number)
     FROM pull_requests p WHERE p.case_id = c.id AND ($2::text IS NULL OR p.repo = $2) AND ${confirmedMerge}
     ORDER BY p.updated_at DESC, p.id LIMIT 1) AS merged,
  ARRAY(SELECT evidence FROM delivery_events WHERE case_id = c.id ORDER BY seq) AS events`;

export function caseDelivery(row: ReleaseRow, releaseRepo?: string): CaseDelivery {
  // Once CI has attested a release, a later merge on the same case must not inherit its evidence.
  const first = row.events[0];
  const merged = first ? { repo: first.repo, number: first.pr } : row.merged;
  return { separate: Boolean(releaseRepo), ...(merged && { merged }), events: row.events };
}
