import type { AuditEntry } from './audit-chain.ts';
import type { Actor, Agent, PolicyVersion, RiskTier } from './domain.ts';

/** A number in a report, with the audit entries it counts, so an auditor can check it (ADR 0025). */
export interface Figure {
  value: number;
  /** The audit entries behind the number, by sequence number. */
  seqs: number[];
}

/** How the decisions on one tier and action type went in the period. */
export interface DecisionRow {
  tier: RiskTier | 'none';
  type: string;
  proposed: Figure;
  /** Let through by the policy on its own. */
  automatic: Figure;
  /** Refused by the policy (a rule, a missing capability, a budget). */
  refused: Figure;
  /** Waited for a person. */
  waited: Figure;
  approvedUnchanged: Figure;
  /** Changed by a person before the decision. */
  amended: Figure;
  rejected: Figure;
  /** From the policy's decision to a person's, for what waited; null if nobody decided any. */
  medianMinutesToDecision: number | null;
}

/** What made the policy's decision stricter than a rule's: capability, budget, halt or breaker. */
export interface LimitRow {
  limitedBy: string;
  count: Figure;
}

export interface ReportIncident {
  number: number;
  title: string;
  status: string;
  trigger: string;
  openedAt: string;
  resolvedAt: string | null;
  postmortem: { summary: string; cause: string; followUps: string } | null;
  /** The incident's own audit entries in the period. */
  seqs: number[];
}

export interface ReportAgent {
  id: string;
  description: string;
  status: Agent['status'];
  pausedReason: string | null;
  /** What the active policy lets it propose; null if the policy grants no capabilities, so it may propose everything. */
  capabilities: string[] | null;
}

/**
 * A tenant's evidence for a period (ADR 0025): who acts, under which policy, how people decided,
 * what went wrong, and whether the audit log is intact. Computed from the audit log and the
 * tenant's current inventory; the same data makes the HTML and the PDF.
 */
export interface Report {
  tenant: { id: string; name: string };
  /** Inclusive dates, `YYYY-MM-DD`, in UTC. */
  period: { from: string; to: string };
  generatedAt: string;
  generatedBy: Actor;
  audit: {
    /** The newest entry when the report was made; the report covers nothing after it. */
    head: { seq: number; hash: string } | null;
    intact: boolean;
    entriesChecked: number;
    anchorsChecked: number;
    latestAnchor: { seq: number; anchoredAt: string } | null;
    /** Why the chain is broken, if it is. */
    problem: string | null;
  };
  agents: ReportAgent[];
  budgets: { actions: string[]; cost: string[] };
  policy: {
    active: { seq: number; version: string } | null;
    /** Versions activated in the period, oldest first, with the audit entry of each activation. */
    versions: (PolicyVersion & { auditSeq: number | null })[];
  };
  decisions: DecisionRow[];
  limits: LimitRow[];
  incidents: ReportIncident[];
}

const figure = (): Figure => ({ value: 0, seqs: [] });

function add(target: Figure, seq: number): void {
  target.value++;
  target.seqs.push(seq);
}

interface ActionTrail {
  type: string;
  tier: RiskTier | 'none';
  proposedSeq: number;
  evaluated: { seq: number; at: string; decision: string; limitedBy: string | null } | null;
  amendedSeqs: number[];
  decided: { seq: number; at: string; approved: boolean } | null;
}

/**
 * How decisions went, per tier and action type, for the actions proposed in these entries (the
 * period's, oldest first). Decisions recorded later than the entries given are not counted.
 */
export function decisionRows(entries: readonly AuditEntry[]): { decisions: DecisionRow[]; limits: LimitRow[] } {
  const trails = new Map<string, ActionTrail>();
  for (const entry of entries) {
    if (entry.subject.type !== 'action') continue;
    const id = entry.subject.id;
    if (entry.eventType === 'action.proposed') {
      trails.set(id, { type: String(entry.payload.type), tier: 'none', proposedSeq: entry.seq, evaluated: null, amendedSeqs: [], decided: null });
      continue;
    }
    const trail = trails.get(id);
    if (!trail) continue;
    if (entry.eventType === 'action.evaluated') {
      trail.tier = (entry.payload.tier as RiskTier | undefined) ?? 'none';
      const limitedBy = typeof entry.payload.limitedBy === 'string' ? entry.payload.limitedBy : null;
      trail.evaluated = { seq: entry.seq, at: entry.occurredAt, decision: String(entry.payload.decision), limitedBy };
    } else if (entry.eventType === 'action.amended') {
      trail.amendedSeqs.push(entry.seq);
    } else if (entry.eventType === 'action.approved' || entry.eventType === 'action.rejected') {
      trail.decided = { seq: entry.seq, at: entry.occurredAt, approved: entry.eventType === 'action.approved' };
    }
  }

  const rows = new Map<string, DecisionRow & { minutes: number[] }>();
  const limits = new Map<string, Figure>();
  for (const trail of trails.values()) {
    const key = `${trail.tier} ${trail.type}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        tier: trail.tier,
        type: trail.type,
        proposed: figure(),
        automatic: figure(),
        refused: figure(),
        waited: figure(),
        approvedUnchanged: figure(),
        amended: figure(),
        rejected: figure(),
        medianMinutesToDecision: null,
        minutes: [],
      };
      rows.set(key, row);
    }
    add(row.proposed, trail.proposedSeq);
    const evaluated = trail.evaluated;
    if (evaluated) {
      if (evaluated.decision === 'allow') add(row.automatic, evaluated.seq);
      if (evaluated.decision === 'deny') add(row.refused, evaluated.seq);
      if (evaluated.decision === 'queue') add(row.waited, evaluated.seq);
      if (evaluated.limitedBy) {
        const count = limits.get(evaluated.limitedBy) ?? figure();
        add(count, evaluated.seq);
        limits.set(evaluated.limitedBy, count);
      }
    }
    for (const seq of trail.amendedSeqs) add(row.amended, seq);
    if (trail.decided) {
      if (!trail.decided.approved) add(row.rejected, trail.decided.seq);
      else if (trail.amendedSeqs.length === 0) add(row.approvedUnchanged, trail.decided.seq);
      if (evaluated) row.minutes.push((Date.parse(trail.decided.at) - Date.parse(evaluated.at)) / 60_000);
    }
  }
  const decisions = [...rows.values()]
    .map(({ minutes, ...row }) => ({ ...row, medianMinutesToDecision: median(minutes) }))
    .sort((a, b) => a.tier.localeCompare(b.tier) || a.type.localeCompare(b.type));
  return {
    decisions,
    limits: [...limits.entries()].map(([limitedBy, count]) => ({ limitedBy, count })).sort((a, b) => a.limitedBy.localeCompare(b.limitedBy)),
  };
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  const at = (i: number) => sorted[i] ?? 0;
  const value = sorted.length % 2 === 1 ? at(middle) : (at(middle - 1) + at(middle)) / 2;
  return Math.round(value * 10) / 10;
}

/** `#3, #5–9, #12`: audit sequence numbers with runs folded, for a printed report. */
export function seqRanges(seqs: readonly number[]): string {
  const sorted = [...new Set(seqs)].sort((a, b) => a - b);
  const parts: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const start = sorted[i] ?? 0;
    let end = start;
    while (sorted[i + 1] === end + 1) {
      end++;
      i++;
    }
    parts.push(end === start ? `#${start}` : `#${start}–${end}`);
  }
  return parts.join(', ');
}
