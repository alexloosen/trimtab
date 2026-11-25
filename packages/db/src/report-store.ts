import { createHash } from 'node:crypto';
import { canonicalize, DEFAULT_TENANT_ID, type Actor, type AuditEntry } from '@trimtab/core';
import { appendAudit, toAuditEntry, type AuditRow } from './audit-store.ts';
import { SHARED_SCHEMA } from './installation.ts';
import { withTransaction, type Pool } from './pool.ts';

const UNDEFINED_TABLE = '42P01';

/** The audit entries recorded in [from, until) up to and including `untilSeq`, oldest first. */
export async function readAuditPeriod(pool: Pool, from: Date, until: Date, untilSeq: number): Promise<AuditEntry[]> {
  const result = await pool.query<AuditRow>(
    'SELECT * FROM audit_entries WHERE occurred_at >= $1 AND occurred_at < $2 AND seq <= $3 ORDER BY seq',
    [from, until, untilSeq],
  );
  return result.rows.map(toAuditEntry);
}

/**
 * A tenant's name from the installation's shared schema (ADR 0021). A database that was never
 * migrated as an installation (e.g. a single-tenant test database) has only the default tenant.
 */
export async function tenantName(pool: Pool, tenantId: string): Promise<string> {
  try {
    const result = await pool.query<{ name: string }>(`SELECT name FROM ${SHARED_SCHEMA}.tenants WHERE id = $1`, [tenantId]);
    return result.rows[0]?.name ?? tenantId;
  } catch (error) {
    if ((error as { code?: string }).code === UNDEFINED_TABLE && tenantId === DEFAULT_TENANT_ID) return 'Default tenant';
    throw error;
  }
}

/** The SHA-256 of a report's canonical JSON: what `report.generated` records and the report shows. */
export function reportHash(report: object): string {
  return createHash('sha256').update(canonicalize(report), 'utf8').digest('hex');
}

/** Records that a report was made, by whom, for which period and with which hash (ADR 0025). */
export async function recordReport(
  pool: Pool,
  input: { from: string; to: string; format: string; sha256: string; headSeq: number | null; by: Actor },
): Promise<void> {
  await withTransaction(pool, (client) =>
    appendAudit(client, {
      actor: input.by,
      eventType: 'report.generated',
      subject: { type: 'report', id: `${input.from}..${input.to}` },
      payload: { from: input.from, to: input.to, format: input.format, sha256: input.sha256, headSeq: input.headSeq },
    }),
  );
}
