import { canonicalize, type JsonObject } from './canonical-json.ts';
import type { Actor } from './domain.ts';

export const CORRECTION_KINDS = ['amended', 'rejected'] as const;
export type CorrectionKind = (typeof CORRECTION_KINDS)[number];

/** One human amendment or rejection of an agent's proposed action. */
export interface CorrectionExample {
  actionId: string;
  caseId: string;
  caseNumber: number | null;
  type: string;
  kind: CorrectionKind;
  comment: string | null;
  amendedFields: string[];
  at: string;
  by: Actor;
}

/** Aggregated pattern of human corrections for one action type of an agent. */
export interface RoleCorrectionPattern {
  actionType: string;
  amendedCount: number;
  rejectedCount: number;
  totalCount: number;
  amendedFields: string[];
  comments: string[];
  suggestedGuideline: string;
  examples: CorrectionExample[];
}

export const ROLE_IMPROVEMENT_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type RoleImprovementStatus = (typeof ROLE_IMPROVEMENT_STATUSES)[number];

/** A proposed edit to an agent's role instructions derived from human corrections (Phase 9.1). */
export interface RoleImprovementProposal {
  id: string;
  agentId: string;
  status: RoleImprovementStatus;
  summary: string;
  baseMarkdown: string;
  proposedMarkdown: string;
  evidenceActionIds: string[];
  patterns: RoleCorrectionPattern[];
  createdBy: Actor;
  decidedBy: Actor | null;
  decisionComment: string | null;
  createdAt: string;
  decidedAt: string | null;
}

/** Everything the console shows for an agent's learning loop: detected patterns and proposals. */
export interface RoleImprovementOverview {
  agentId: string;
  hasRoleDefinition: boolean;
  currentMarkdown: string | null;
  correctionCount: number;
  patterns: RoleCorrectionPattern[];
  proposals: RoleImprovementProposal[];
}

/** Compares original and amended action target/payload objects and lists changed field paths. */
export function diffAmendedFields(
  original: { target: JsonObject; payload: JsonObject },
  current: { target: JsonObject; payload: JsonObject },
): string[] {
  const changed: string[] = [];
  for (const [scope, before, after] of [
    ['target', original.target, current.target],
    ['payload', original.payload, current.payload],
  ] as const) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const key of [...keys].sort()) {
      if (canonicalize(before[key] ?? null) !== canonicalize(after[key] ?? null)) {
        changed.push(`${scope}.${key}`);
      }
    }
  }
  return changed;
}

function normalizeComment(comment: string | null): string | null {
  if (!comment) return null;
  const cleaned = comment.replace(/\s+/g, ' ').trim();
  return cleaned.length > 0 ? cleaned : null;
}

function summarizeGuideline(actionType: string, amendedFields: readonly string[], comments: readonly string[], amendedCount: number, rejectedCount: number): string {
  const parts: string[] = [];
  if (comments.length > 0) {
    const topComments = comments.slice(0, 2).map((c) => (c.endsWith('.') ? c.slice(0, -1) : c));
    parts.push(`Follow human feedback: ${topComments.join('; ')}.`);
  }
  if (amendedFields.length > 0) {
    parts.push(`Double-check ${amendedFields.slice(0, 3).map((field) => `\`${field}\``).join(', ')} before proposing \`${actionType}\`.`);
  }
  if (parts.length === 0) {
    if (rejectedCount > amendedCount) {
      parts.push(`Verify preconditions carefully before proposing \`${actionType}\` (${rejectedCount} prior rejections).`);
    } else {
      parts.push(`Review target and payload accuracy carefully before proposing \`${actionType}\`.`);
    }
  }
  return parts.join(' ');
}

/**
 * Groups an agent's human amendments and rejections by action type into concrete recurring patterns.
 * Examples should be newest first so the most recent human comments appear first.
 */
export function extractCorrectionPatterns(examples: readonly CorrectionExample[]): RoleCorrectionPattern[] {
  const byType = new Map<string, CorrectionExample[]>();
  for (const example of examples) {
    const list = byType.get(example.type) ?? [];
    list.push(example);
    byType.set(example.type, list);
  }

  const patterns: RoleCorrectionPattern[] = [];
  for (const [actionType, group] of byType.entries()) {
    let amendedCount = 0;
    let rejectedCount = 0;
    const fieldCounts = new Map<string, number>();
    const commentCounts = new Map<string, { text: string; count: number; firstIndex: number }>();

    group.forEach((example, idx) => {
      if (example.kind === 'amended') amendedCount++;
      else rejectedCount++;
      for (const field of example.amendedFields) {
        fieldCounts.set(field, (fieldCounts.get(field) ?? 0) + 1);
      }
      const normalized = normalizeComment(example.comment);
      if (normalized) {
        const key = normalized.toLowerCase();
        const existing = commentCounts.get(key);
        if (existing) {
          existing.count++;
        } else {
          commentCounts.set(key, { text: normalized, count: 1, firstIndex: idx });
        }
      }
    });

    const amendedFields = [...fieldCounts.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([field]) => field);

    const comments = [...commentCounts.values()]
      .sort((a, b) => b.count - a.count || a.firstIndex - b.firstIndex)
      .slice(0, 6)
      .map((entry) => entry.text);

    patterns.push({
      actionType,
      amendedCount,
      rejectedCount,
      totalCount: group.length,
      amendedFields,
      comments,
      suggestedGuideline: summarizeGuideline(actionType, amendedFields, comments, amendedCount, rejectedCount),
      examples: group.slice(0, 10),
    });
  }

  return patterns.sort((a, b) => b.totalCount - a.totalCount || a.actionType.localeCompare(b.actionType));
}

const LEARNED_HEADING = '## Learned guidelines';

function formatEvidenceRefs(examples: readonly CorrectionExample[]): string {
  const refs = examples
    .slice(0, 4)
    .map((ex) => (ex.caseNumber !== null ? `TT-${ex.caseNumber}` : ex.actionId.slice(0, 8)));
  const unique = [...new Set(refs)];
  return unique.length > 0 ? ` (${unique.join(', ')})` : '';
}

/**
 * Deterministically drafts a concrete, reviewable edit to a role's Markdown file from recurring
 * human correction patterns without altering YAML front matter or existing instructions.
 */
export function draftRoleImprovement(
  baseMarkdown: string,
  patterns: readonly RoleCorrectionPattern[],
): { proposedMarkdown: string; summary: string; evidenceActionIds: string[] } {
  const evidenceSet = new Set<string>();
  const newBullets: string[] = [];

  for (const pattern of patterns) {
    for (const ex of pattern.examples) evidenceSet.add(ex.actionId);
    const refs = formatEvidenceRefs(pattern.examples);
    newBullets.push(`- **\`${pattern.actionType}\`**: ${pattern.suggestedGuideline}${refs}`);
  }

  const normalizedBase = baseMarkdown.replace(/\r\n/g, '\n').trimEnd();
  const headingPattern = /^##\s+Learned guidelines\s*$/m;
  const headingMatch = headingPattern.exec(normalizedBase);

  let proposedMarkdown: string;
  if (headingMatch) {
    const headingStart = headingMatch.index;
    const afterHeading = headingStart + headingMatch[0].length;
    const rest = normalizedBase.slice(afterHeading);
    const nextHeadingMatch = /\n##\s+/.exec(rest);
    const sectionEnd = nextHeadingMatch ? afterHeading + nextHeadingMatch.index : normalizedBase.length;
    const existingSection = normalizedBase.slice(afterHeading, sectionEnd);

    const existingLines = existingSection
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    const updatedLines = [...existingLines];

    for (const bullet of newBullets) {
      const prefix = bullet.slice(0, bullet.indexOf('**:') + 3);
      const existingIdx = updatedLines.findIndex((line) => line.startsWith(prefix));
      if (existingIdx >= 0) {
        updatedLines[existingIdx] = bullet;
      } else {
        updatedLines.push(bullet);
      }
    }

    const before = normalizedBase.slice(0, afterHeading);
    const after = normalizedBase.slice(sectionEnd);
    proposedMarkdown = `${before}\n\n${updatedLines.join('\n')}${after ? `\n${after.replace(/^\n+/, '')}` : ''}\n`;
  } else {
    proposedMarkdown = `${normalizedBase}\n\n${LEARNED_HEADING}\n\n${newBullets.join('\n')}\n`;
  }

  const actionTypes = patterns.map((p) => p.actionType);
  const totalCorrections = patterns.reduce((sum, p) => sum + p.totalCount, 0);
  const summary = `Update role guidelines for ${actionTypes.join(', ')} based on ${totalCorrections} human ${totalCorrections === 1 ? 'correction' : 'corrections'}`;

  return {
    proposedMarkdown,
    summary,
    evidenceActionIds: [...evidenceSet],
  };
}
