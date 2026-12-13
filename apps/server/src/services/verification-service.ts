import { ValidationError, type VerificationArtifact } from '@trimtab/core';
import { externalSummary } from './external-summary.ts';
import { getCase, listVerificationArtifacts, recordVerificationArtifact, type Pool, type RecordVerificationInput } from '@trimtab/db';

const WEB_URL = /^https?:\/\/\S+$/;
const DATA_IMAGE_URL = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
const MAX_DATA_URL_LENGTH = 400_000;

/**
 * Use cases for structured verification artifacts (test/lint/typecheck runs, diff stats, preview URLs,
 * and visual screenshots) recorded by agents or approvers on a case (Phase 8.2).
 */
export class VerificationService {
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  async record(input: RecordVerificationInput): Promise<VerificationArtifact> {
    if (!input.summary.trim()) throw new ValidationError('Verification summary must not be empty');
    if (input.previewUrl && !WEB_URL.test(input.previewUrl)) {
      throw new ValidationError('previewUrl must be an http:// or https:// address');
    }
    for (const shot of input.screenshots ?? []) {
      if (!shot.label.trim()) throw new ValidationError('Each screenshot needs a label');
      if (shot.url && !WEB_URL.test(shot.url)) throw new ValidationError('Screenshot url must be an http:// or https:// address');
      if (shot.dataUrl) {
        if (shot.dataUrl.length > MAX_DATA_URL_LENGTH) {
          throw new ValidationError(`Screenshot "${shot.label}" dataUrl exceeds the ${MAX_DATA_URL_LENGTH}-byte limit`);
        }
        if (!DATA_IMAGE_URL.test(shot.dataUrl)) {
          throw new ValidationError(`Screenshot "${shot.label}" dataUrl must be a base64 PNG, JPEG, or WebP image`);
        }
      }
      if (!shot.url && !shot.dataUrl) {
        throw new ValidationError(`Screenshot "${shot.label}" needs either a url or a dataUrl`);
      }
    }
    return recordVerificationArtifact(this.#pool, input.externalRunId
      ? { ...input, summary: externalSummary(input.summary) } : input);
  }

  /** Throws NotFoundError for an unknown case. Newest first. */
  async ofCase(caseId: string, options?: { summary?: boolean; artifact?: string }): Promise<VerificationArtifact[]> {
    await getCase(this.#pool, caseId);
    return listVerificationArtifacts(this.#pool, caseId, options?.summary, options?.artifact);
  }

  /**
   * Summarizes the latest verification facts for a case (optionally filtered to `headSha`), used
   * by the policy engine when evaluating evidence- and path-aware rules (Phase 8.3).
   */
  async latestFactsForCase(
    caseId: string,
    headSha?: string | null,
  ): Promise<{ checksPassed: boolean | undefined; touchedPaths: string[] }> {
    const all = await listVerificationArtifacts(this.#pool, caseId, true);
    const matching = headSha ? all.filter((a) => a.headSha === headSha) : all;
    const latestChecks = matching.find((a) => a.kind === 'checks');
    const checksPassed = latestChecks ? latestChecks.status === 'passed' : undefined;
    const latestWithPaths = matching.find((a) => a.touchedPaths.length > 0);
    return {
      checksPassed,
      touchedPaths: latestWithPaths?.touchedPaths ?? [],
    };
  }
}
