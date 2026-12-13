import { createHash, randomUUID } from 'node:crypto';
import {
  normalizeRepoPaths,
  NotFoundError,
  type Actor,
  type ActorType,
  type VerificationArtifact,
  type VerificationCheckItem,
  type VerificationDiffStats,
  type VerificationKind,
  type VerificationScreenshot,
  type VerificationStatus,
} from '@trimtab/core';
import { appendAudit } from './audit-store.ts';
import { assertExternalRunOwner } from './external-run-store.ts';
import { withTransaction, type Pool } from './pool.ts';

interface VerificationRow {
  id: string;
  case_id: string;
  run_id: string | null;
  recorded_by_type: ActorType;
  recorded_by_id: string;
  kind: VerificationKind;
  status: VerificationStatus;
  summary: string;
  head_sha: string | null;
  touched_paths: string[];
  checks: VerificationCheckItem[];
  diff_stats: VerificationDiffStats | null;
  preview_url: string | null;
  screenshots: VerificationScreenshot[];
  created_at: Date;
}

function toArtifact(row: VerificationRow): VerificationArtifact {
  return {
    id: row.id,
    caseId: row.case_id,
    runId: row.run_id,
    recordedBy: { type: row.recorded_by_type, id: row.recorded_by_id },
    kind: row.kind,
    status: row.status,
    summary: row.summary,
    headSha: row.head_sha,
    touchedPaths: row.touched_paths ?? [],
    checks: row.checks ?? [],
    diffStats: row.diff_stats ?? null,
    previewUrl: row.preview_url,
    screenshots: row.screenshots ?? [],
    createdAt: row.created_at.toISOString(),
  };
}

export interface RecordVerificationInput {
  caseId: string;
  externalRunId?: string;
  runId?: string | null;
  kind: VerificationKind;
  status: VerificationStatus;
  summary: string;
  headSha?: string | null;
  touchedPaths?: string[];
  checks?: VerificationCheckItem[];
  diffStats?: VerificationDiffStats | null;
  previewUrl?: string | null;
  screenshots?: VerificationScreenshot[];
  by: Actor;
}

/**
 * Persists a structured verification artifact and records `verification.recorded` (with a SHA-256
 * digest of the full report) in the append-only audit log inside the same transaction.
 */
export async function recordVerificationArtifact(pool: Pool, input: RecordVerificationInput): Promise<VerificationArtifact> {
  return withTransaction(pool, async (client) => {
    const exists = await client.query<{ id: string }>('SELECT id FROM cases WHERE id = $1 FOR SHARE', [input.caseId]);
    if (!exists.rows[0]) throw new NotFoundError('Case', input.caseId);
    if (input.externalRunId) {
      await assertExternalRunOwner(client, input.externalRunId, input.caseId, input.by, input.runId);
    }

    const touchedPaths = normalizeRepoPaths(input.touchedPaths ?? []);
    const checks = input.checks ?? [];
    const screenshots = input.screenshots ?? [];

    const inserted = await client.query<VerificationRow>(
      `INSERT INTO verification_artifacts
         (id, case_id, run_id, recorded_by_type, recorded_by_id, kind, status, summary, head_sha,
          touched_paths, checks, diff_stats, preview_url, screenshots, external_run_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14::jsonb, $15)
       RETURNING *`,
      [
        randomUUID(),
        input.caseId,
        input.runId ?? null,
        input.by.type,
        input.by.id,
        input.kind,
        input.status,
        input.summary.trim(),
        input.headSha ?? null,
        touchedPaths,
        JSON.stringify(checks),
        input.diffStats ? JSON.stringify(input.diffStats) : null,
        input.previewUrl ?? null,
        JSON.stringify(screenshots),
        input.externalRunId ?? null,
      ],
    );
    const artifact = toArtifact(inserted.rows[0]!);
    const digest = createHash('sha256')
      .update(
        JSON.stringify({
          kind: artifact.kind,
          status: artifact.status,
          summary: artifact.summary,
          headSha: artifact.headSha,
          touchedPaths: artifact.touchedPaths,
          checks: artifact.checks,
          diffStats: artifact.diffStats,
          previewUrl: artifact.previewUrl,
        }),
        'utf8',
      )
      .digest('hex');

    await appendAudit(client, {
      actor: input.by,
      eventType: 'verification.recorded',
      subject: { type: 'verification', id: artifact.id },
      caseId: artifact.caseId,
      payload: {
        kind: artifact.kind,
        status: artifact.status,
        headSha: artifact.headSha,
        runId: artifact.runId,
        ...(input.externalRunId && { externalRunId: input.externalRunId }),
        touchedPathsCount: artifact.touchedPaths.length,
        checksCount: artifact.checks.length,
        checksPassed: artifact.checks.filter((c) => c.status === 'passed').length,
        checksFailed: artifact.checks.filter((c) => c.status === 'failed').length,
        hasPreviewUrl: artifact.previewUrl !== null,
        screenshotsCount: artifact.screenshots.length,
        payloadSha256: digest,
      },
    });
    return artifact;
  });
}

/** Verification artifacts of a case, newest first. */
export async function listVerificationArtifacts(pool: Pool, caseId: string, summary = false, artifact?: string): Promise<VerificationArtifact[]> {
  const columns = summary ? `id, case_id, run_id, recorded_by_type, recorded_by_id, kind, status, summary, head_sha,
    touched_paths, diff_stats, preview_url, created_at,
    (SELECT jsonb_agg(item - 'output' ORDER BY ord) FROM jsonb_array_elements(checks) WITH ORDINALITY AS c(item, ord)) AS checks,
    (SELECT jsonb_agg(jsonb_build_object('label', item->>'label') ORDER BY ord)
      FROM jsonb_array_elements(screenshots) WITH ORDINALITY AS s(item, ord)) AS screenshots` : '*';
  const result = await pool.query<VerificationRow>(
    `SELECT ${columns} FROM verification_artifacts WHERE case_id = $1 AND ($2::uuid IS NULL OR id=$2) ORDER BY created_at DESC, id DESC`,
    [caseId, artifact ?? null],
  );
  return result.rows.map(toArtifact);
}
