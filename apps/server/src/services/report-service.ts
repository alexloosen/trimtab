import {
  decisionRows,
  incidentReference,
  redactSensitiveText,
  ValidationError,
  type Actor,
  type Report,
  type ReportAgent,
  type ReportIncident,
} from '@trimtab/core';
import { getAuditHead, getIncident, listAgents, listIncidents, listPolicyVersions, readAuditPeriod, recordReport, reportHash, tenantName, type Pool } from '@trimtab/db';
import type { Budget, CostBudget, Policy } from '@trimtab/policy';
import type { AuditService } from './audit-service.ts';
import type { PolicySource } from './policy-source.ts';

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;
/** A year and a day: a report covers at most one year, e.g. for an annual review. */
const MAX_DAYS = 366;

export type ReportFormat = 'json' | 'html' | 'pdf';

function parseDate(value: string, what: string): Date {
  const date = new Date(`${value}T00:00:00Z`);
  if (!DATE.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new ValidationError(`${what} must be a date like 2026-11-25`);
  }
  return date;
}

function capabilities(policy: Policy, agentId: string): string[] | null {
  if (!policy.agents) return null;
  return (policy.agents[agentId]?.may ?? []).map((capability) => {
    const target = Object.entries(capability.target).map(([field, pattern]) => `${field} ${pattern}`);
    return target.length > 0 ? `${capability.match} (${target.join(', ')})` : capability.match;
  });
}

const budgetLine = (budget: Budget) => `${budget.match}: at most ${budget.max} per ${budget.per}, then ${budget.onExceed === 'deny' ? 'refused' : 'waits for a person'}`;
const costLine = (budget: CostBudget) => `${budget.usd} USD per ${budget.per} on agent runs`;

/**
 * Reports for auditors (ADR 0025): a tenant's evidence for a period, built from its audit log and its
 * current inventory. Making one is itself audited (`report.generated`), with the report's hash.
 */
export class ReportService {
  readonly #pool: Pool;
  readonly #tenantId: string;
  readonly #policy: PolicySource;
  readonly #audit: AuditService;

  constructor(pool: Pool, tenantId: string, policy: PolicySource, audit: AuditService) {
    this.#pool = pool;
    this.#tenantId = tenantId;
    this.#policy = policy;
    this.#audit = audit;
  }

  /** The report for the period from `from` to `to`, both inclusive (UTC dates), and its hash. */
  async build(period: { from: string; to: string }, by: Actor): Promise<{ report: Report; sha256: string }> {
    const start = parseDate(period.from, 'from');
    const end = new Date(parseDate(period.to, 'to').getTime() + DAY_MS);
    if (end <= start) throw new ValidationError('to must not be before from');
    if ((end.getTime() - start.getTime()) / DAY_MS > MAX_DAYS) throw new ValidationError(`A report covers at most ${MAX_DAYS} days`);

    // Everything is read up to the head as it is now, so the report and its hash refer to one state.
    const head = await getAuditHead(this.#pool);
    const entries = head ? await readAuditPeriod(this.#pool, start, end, head.seq) : [];
    const [policy, integrity, agents, versions, incidents, name] = await Promise.all([
      this.#policy.current(),
      this.#audit.verify(),
      listAgents(this.#pool),
      listPolicyVersions(this.#pool),
      listIncidents(this.#pool),
      tenantName(this.#pool, this.#tenantId),
    ]);
    const inPeriod = (iso: string) => iso >= start.toISOString() && iso < end.toISOString();
    const activations = new Map(entries.filter((entry) => entry.eventType === 'policy.activated').map((entry) => [Number(entry.payload.seq), entry.seq]));

    const reportIncidents: ReportIncident[] = [];
    for (const incident of incidents.filter((candidate) => inPeriod(candidate.createdAt)).reverse()) {
      const detail = await getIncident(this.#pool, incident.id);
      reportIncidents.push({
        number: incident.number,
        title: `${incidentReference(incident.number)}: ${redactSensitiveText(incident.title)}`,
        status: incident.status,
        trigger: incident.trigger.kind === 'person' ? 'opened by a person' : redactSensitiveText(`${incident.trigger.kind} ${incident.trigger.rule}`),
        openedAt: incident.createdAt,
        resolvedAt: incident.resolved?.at ?? null,
        postmortem: detail.postmortem ? {
          summary: redactSensitiveText(detail.postmortem.summary),
          cause: redactSensitiveText(detail.postmortem.cause),
          followUps: redactSensitiveText(detail.postmortem.followUps),
        } : null,
        seqs: entries.filter((entry) => entry.subject.type === 'incident' && entry.subject.id === incident.id).map((entry) => entry.seq),
      });
    }

    const report: Report = {
      tenant: { id: this.#tenantId, name: redactSensitiveText(name) },
      period: { from: period.from, to: period.to },
      generatedAt: new Date().toISOString(),
      generatedBy: by,
      audit: integrity.ok
        ? {
            head,
            intact: true,
            entriesChecked: integrity.checked,
            anchorsChecked: integrity.anchorsChecked,
            latestAnchor: integrity.latestAnchor ? { seq: integrity.latestAnchor.seq, anchoredAt: integrity.latestAnchor.anchoredAt } : null,
            problem: null,
          }
        : { head, intact: false, entriesChecked: integrity.checked, anchorsChecked: 0, latestAnchor: null, problem: `Entry ${integrity.seq}: ${integrity.reason}` },
      agents: agents.map(
        (agent): ReportAgent => ({
          id: agent.id,
          description: redactSensitiveText(agent.description),
          status: agent.status,
          pausedReason: agent.pausedReason ? redactSensitiveText(agent.pausedReason) : null,
          capabilities: capabilities(policy, agent.id)?.map(value => redactSensitiveText(value)) ?? null,
        }),
      ),
      budgets: { actions: policy.budgets.map(budgetLine), cost: policy.costBudgets.map(costLine) },
      policy: {
        active: versions[0] ? { seq: versions[0].seq, version: versions[0].version } : null,
        versions: versions
          .filter((version) => inPeriod(version.activatedAt))
          .reverse()
          .map((version) => ({ ...version, reason: redactSensitiveText(version.reason), auditSeq: activations.get(version.seq) ?? null })),
      },
      ...decisionRows(entries),
      incidents: reportIncidents,
    };
    return { report, sha256: reportHash(report) };
  }

  /** Builds the report and records that it was made, in which format and with which hash. */
  async generate(period: { from: string; to: string }, format: ReportFormat, by: Actor): Promise<{ report: Report; sha256: string }> {
    const built = await this.build(period, by);
    await recordReport(this.#pool, { ...period, format, sha256: built.sha256, headSeq: built.report.audit.head?.seq ?? null, by });
    return built;
  }
}
