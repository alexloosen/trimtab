import { createHash } from 'node:crypto';
import { withTransaction, type Pool } from './pool.ts';

interface RecoveryRow {
  status?: string;
  repository?: string | null;
  requires_two?: boolean;
  first_approval_by?: string | null;
  execution_connector?: string | null;
  reconciliation?: string | null;
}

/**
 * Compare the work behind the audit entries, including the policy and the state of each decision.
 * Select columns shared by the old and new builds. A cursor bounds memory even for long histories.
 */
export async function recoverySummary(pool: Pool) {
  return withTransaction(pool, async client => {
    const hash = createHash('sha256');
    const counts = { cases: 0, actions: 0, queued: 0, policyVersions: 0 };
    const projects = (await client.query("SELECT 1 FROM schema_migrations WHERE name = '044_project_access.sql'")).rowCount;
    const effects = (await client.query("SELECT 1 FROM schema_migrations WHERE name = '045_effect_recovery.sql'")).rowCount;
    const queries = {
      cases: `SELECT id, title, status${projects ? ', repository' : ''} FROM cases ORDER BY id`,
      actions: `SELECT id, case_id, agent_id, type, target, payload, revision, status, policy_version,
                       decided_by_type, decided_by_id, decided_at, decision_comment
                       ${projects ? ', requires_two, first_approval_by' : ''}
                       ${effects ? ', execution_connector, reconciliation' : ''}
                FROM actions ORDER BY id`,
      policyVersions: 'SELECT seq, version, source FROM policy_versions ORDER BY seq',
    } as const;
    for (const kind of ['cases', 'actions', 'policyVersions'] as const) {
      hash.update(kind);
      await client.query('DECLARE recovery_rows NO SCROLL CURSOR FOR ' + queries[kind]);
      for (;;) {
        const { rows } = await client.query<RecoveryRow>('FETCH 500 FROM recovery_rows');
        if (!rows.length) break;
        counts[kind] += rows.length;
        for (const row of rows) {
          if (kind === 'actions' && row.status === 'queued') counts.queued++;
          // A migration must preserve the exact v1 fingerprint of rows with the new defaults.
          if (row.execution_connector === null) delete row.execution_connector;
          if (row.reconciliation === null) delete row.reconciliation;
          if (row.repository === null) delete row.repository;
          if (row.requires_two === false) {
            delete row.requires_two;
            delete row.first_approval_by;
          }
          hash.update(JSON.stringify(row)).update('\n');
        }
      }
      await client.query('CLOSE recovery_rows');
    }
    return { ...counts, workHash: hash.digest('hex') };
  });
}
