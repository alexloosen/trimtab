import { NotFoundError } from '@trimtab/core';
import type { Pool } from './pool.ts';

const parents = {
  case: 'SELECT repository FROM cases WHERE id = $1',
  action: 'SELECT c.repository FROM actions a JOIN cases c ON c.id = a.case_id WHERE a.id = $1',
  run: 'SELECT c.repository FROM agent_runs r JOIN cases c ON c.id = r.case_id WHERE r.id = $1',
  pullRequest: 'SELECT c.repository FROM pull_requests p JOIN cases c ON c.id = p.case_id WHERE p.id = $1',
};

export type ProjectResource = keyof typeof parents;

/** Resolve the immutable parent without loading the protected record or its contents. */
export async function repositoryOf(pool: Pool, resource: ProjectResource, id: string): Promise<string | null> {
  const { rows } = await pool.query<{ repository: string | null }>(parents[resource], [id]);
  if (!rows[0]) throw new NotFoundError(resource, id);
  return rows[0].repository;
}

export async function boundRepositories(pool: Pool): Promise<string[]> {
  // Deleting an operational case leaves its audit entries protected.
  const { rows } = await pool.query<{ repository: string }>(`
    SELECT repository FROM cases WHERE repository IS NOT NULL
    UNION
    SELECT payload->>'repository' FROM audit_entries WHERE event_type = 'case.opened' AND payload ? 'repository'`);
  return rows.map(row => row.repository);
}
