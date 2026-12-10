import { createHash } from 'node:crypto';
import {
  ConflictError,
  NotFoundError,
  ValidationError,
  draftRoleImprovement,
  extractCorrectionPatterns,
  type Actor,
  type RoleImprovementOverview,
  type RoleImprovementProposal,
} from '@trimtab/core';
import {
  decideRoleImprovementProposal,
  getAgent,
  getRoleImprovementProposal,
  insertRoleImprovementProposal,
  listAgentCorrections,
  listRoleImprovementProposals,
  type Pool,
} from '@trimtab/db';
import { parseRole } from '../runner/roles.ts';
import type { SettingsService } from './settings-service.ts';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface ProposeRoleImprovementInput {
  by: Actor;
  /** Minimum human corrections required per action type when auto-drafting. Defaults to 2. */
  minCount?: number;
  /** Optional custom Markdown to propose instead of the deterministic draft. */
  proposedMarkdown?: string;
  /** Optional custom summary for the proposal. */
  summary?: string;
}

/**
 * Analyzes recurring human amendments and rejections per agent role, drafts concrete Markdown
 * updates to `agents/roles/<id>.md` with linked example actions as evidence, and applies approved
 * updates through `SettingsService` (live-reloaded and audited).
 */
export class RoleImprovementService {
  readonly #pool: Pool;
  readonly #settings: SettingsService;

  constructor(pool: Pool, settings: SettingsService) {
    this.#pool = pool;
    this.#settings = settings;
  }

  async #requireAgent(agentId: string): Promise<void> {
    const agent = await getAgent(this.#pool, agentId);
    if (!agent) throw new NotFoundError('Agent', agentId);
  }

  async #currentRoleMarkdown(agentId: string): Promise<string | null> {
    const overview = await this.#settings.overview();
    const role = overview.roles.find((entry) => entry.id === agentId);
    if (!role) return null;
    return role.console?.text ?? role.base?.text ?? null;
  }

  /** Returns detected human correction patterns and existing improvement proposals for an agent. */
  async overview(agentId: string): Promise<RoleImprovementOverview> {
    await this.#requireAgent(agentId);
    const [corrections, currentMarkdown, proposals] = await Promise.all([
      listAgentCorrections(this.#pool, agentId),
      this.#currentRoleMarkdown(agentId),
      listRoleImprovementProposals(this.#pool, agentId),
    ]);
    return {
      agentId,
      hasRoleDefinition: currentMarkdown !== null,
      currentMarkdown,
      correctionCount: corrections.length,
      patterns: extractCorrectionPatterns(corrections),
      proposals,
    };
  }

  /** Drafts (or validates a supplied) role improvement proposal and stores it for human approval. */
  async propose(agentId: string, input: ProposeRoleImprovementInput): Promise<RoleImprovementProposal> {
    await this.#requireAgent(agentId);
    const baseMarkdown = await this.#currentRoleMarkdown(agentId);
    if (baseMarkdown === null) {
      throw new ValidationError(`Agent ${agentId} has no managed role definition to improve`);
    }

    const corrections = await listAgentCorrections(this.#pool, agentId);
    const allPatterns = extractCorrectionPatterns(corrections);
    const minCount = input.minCount ?? 2;

    let proposedMarkdown: string;
    let summary: string;
    let evidenceActionIds: string[];
    let usedPatterns = allPatterns.filter((pattern) => pattern.totalCount >= minCount);

    if (input.proposedMarkdown !== undefined) {
      proposedMarkdown = input.proposedMarkdown;
      if (usedPatterns.length === 0) usedPatterns = allPatterns;
      evidenceActionIds = [...new Set(usedPatterns.flatMap((p) => p.examples.map((ex) => ex.actionId)))];
      summary = input.summary?.trim() || `Proposed update to role instructions for ${agentId}`;
    } else {
      if (usedPatterns.length === 0) {
        throw new ValidationError(
          `Not enough recurring human corrections for ${agentId} (need at least ${minCount} for an action type; found ${corrections.length} total)`,
        );
      }
      const draft = draftRoleImprovement(baseMarkdown, usedPatterns);
      proposedMarkdown = draft.proposedMarkdown;
      summary = input.summary?.trim() || draft.summary;
      evidenceActionIds = draft.evidenceActionIds;
    }

    if (proposedMarkdown.replace(/\r\n/g, '\n').trim() === baseMarkdown.replace(/\r\n/g, '\n').trim()) {
      throw new ValidationError('The proposed role instructions make no changes to the current role definition');
    }

    // Validate the resulting Markdown front matter & structure before persisting.
    try {
      parseRole(agentId, proposedMarkdown);
    } catch (error) {
      throw new ValidationError(error instanceof Error ? error.message : String(error));
    }

    return insertRoleImprovementProposal(this.#pool, {
      agentId,
      summary,
      baseMarkdown,
      proposedMarkdown,
      proposedSha256: sha256(proposedMarkdown),
      evidenceActionIds,
      patterns: usedPatterns,
      by: input.by,
    });
  }

  /** Approves (applying the role update via SettingsService) or rejects a pending proposal. */
  async decide(
    proposalId: string,
    decision: { approve: boolean; by: Actor; comment?: string },
  ): Promise<RoleImprovementProposal> {
    const proposal = await getRoleImprovementProposal(this.#pool, proposalId);
    if (!proposal) throw new NotFoundError('Role improvement proposal', proposalId);
    if (proposal.status !== 'pending') {
      throw new ConflictError(`Role improvement proposal ${proposalId} is already ${proposal.status}`);
    }

    if (decision.approve) {
      try {
        parseRole(proposal.agentId, proposal.proposedMarkdown);
      } catch (error) {
        throw new ValidationError(error instanceof Error ? error.message : String(error));
      }
      await this.#settings.update([{ key: `doc:role:${proposal.agentId}`, value: proposal.proposedMarkdown }], decision.by);
    }

    return decideRoleImprovementProposal(this.#pool, proposalId, {
      approve: decision.approve,
      by: decision.by,
      comment: decision.comment,
      proposedSha256: sha256(proposal.proposedMarkdown),
    });
  }
}
