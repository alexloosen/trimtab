import { seqRanges, type DecisionRow, type Figure, type Report } from '@trimtab/core';

const escape = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const date = (iso: string | null) => (iso ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : '—');
const cells = (values: (string | number)[], tag = 'td') => values.map((value) => `<${tag}>${typeof value === 'number' ? value : escape(value)}</${tag}>`).join('');
const table = (head: string[], rows: (string | number)[][]) =>
  rows.length === 0
    ? '<p class="muted">None in this period.</p>'
    : `<table><thead><tr>${cells(head, 'th')}</tr></thead><tbody>${rows.map((row) => `<tr>${cells(row)}</tr>`).join('')}</tbody></table>`;

/** The figures of a decision row, in the order of the decisions table. */
export const DECISION_FIGURES: [string, (row: DecisionRow) => Figure][] = [
  ['Proposed', (row) => row.proposed],
  ['Automatic', (row) => row.automatic],
  ['Refused', (row) => row.refused],
  ['Waited', (row) => row.waited],
  ['Approved unchanged', (row) => row.approvedUnchanged],
  ['Amended', (row) => row.amended],
  ['Rejected', (row) => row.rejected],
];

/**
 * A report as one self-contained HTML page, made for reading and printing (ADR 0025). Every figure
 * is traced to its audit entries in the last section.
 */
export function renderReportHtml(report: Report, sha256: string): string {
  const { audit } = report;
  const sections = [
    `<header>
      <h1>Evidence report: ${escape(report.tenant.name)}</h1>
      <p>${escape(report.period.from)} to ${escape(report.period.to)} · tenant <code>${escape(report.tenant.id)}</code></p>
      <p class="muted">Generated ${date(report.generatedAt)} by ${escape(`${report.generatedBy.type}:${report.generatedBy.id}`)}.
      Covers the audit log up to entry ${audit.head ? `#${audit.head.seq} (<code>${audit.head.hash}</code>)` : '— (empty)'}.
      Report SHA-256 <code>${sha256}</code>, recorded in the audit log as <code>report.generated</code>.</p>
    </header>`,
    `<section><h2>Audit log integrity</h2>
      <p class="${audit.intact ? 'ok' : 'broken'}">${
        audit.intact
          ? `Intact: ${audit.entriesChecked} entries checked, matching ${audit.anchorsChecked} anchors${audit.latestAnchor ? `; the newest covers entry #${audit.latestAnchor.seq} (${date(audit.latestAnchor.anchoredAt)})` : ''}.`
          : `BROKEN: ${escape(audit.problem ?? 'unknown problem')} (${audit.entriesChecked} entries checked).`
      }</p></section>`,
    `<section><h2>Agents and what they may do</h2>
      ${table(
        ['Agent', 'What it does', 'Status', 'May propose'],
        report.agents.map((agent) => [
          agent.id,
          agent.description || '—',
          agent.status + (agent.pausedReason ? `: ${agent.pausedReason}` : ''),
          agent.capabilities === null ? 'everything (the policy grants no capabilities)' : agent.capabilities.join(', ') || 'nothing',
        ]),
      )}
      <h3>Budgets</h3>
      ${table(['Limit'], [...report.budgets.actions, ...report.budgets.cost].map((line) => [line]))}</section>`,
    `<section><h2>Policy</h2>
      <p>Active: ${report.policy.active ? `version ${report.policy.active.seq}, <code>${escape(report.policy.active.version)}</code>` : 'none'}.</p>
      ${table(
        ['Version', 'Activated', 'Why', 'Proposed by', 'Approved by', 'Audit entry'],
        report.policy.versions.map((version) => [
          `${version.seq} ${version.version}`,
          date(version.activatedAt),
          version.reason,
          version.change?.requestedBy?.id ?? `${version.activatedBy.type}:${version.activatedBy.id}`,
          version.change?.approvedBy?.id ?? '—',
          version.auditSeq ? `#${version.auditSeq}` : '—',
        ]),
      )}</section>`,
    `<section><h2>Decisions</h2>
      <p class="muted">Actions proposed in the period, by risk tier and type: let through by the policy, refused by it, or waiting for a person, and what people decided.</p>
      ${table(
        ['Tier', 'Type', ...DECISION_FIGURES.map(([name]) => name), 'Median minutes to a decision'],
        report.decisions.map((row) => [row.tier, row.type, ...DECISION_FIGURES.map(([, pick]) => pick(row).value), row.medianMinutesToDecision ?? '—']),
      )}
      <h3>Stricter than the rule</h3>
      ${table(['Because of', 'Actions', 'Audit entries'], report.limits.map((limit) => [limit.limitedBy, limit.count.value, seqRanges(limit.count.seqs)]))}</section>`,
    `<section><h2>Incidents</h2>
      ${
        report.incidents.length === 0
          ? '<p class="muted">None in this period.</p>'
          : report.incidents
              .map(
                (incident) => `<article>
          <h3>${escape(incident.title)}</h3>
          <p class="muted">${escape(incident.status)} · ${escape(incident.trigger)} · opened ${date(incident.openedAt)} · resolved ${date(incident.resolvedAt)} · audit entries ${escape(seqRanges(incident.seqs)) || '—'}</p>
          ${
            incident.postmortem
              ? `<dl><dt>Summary</dt><dd>${escape(incident.postmortem.summary)}</dd><dt>Cause</dt><dd>${escape(incident.postmortem.cause)}</dd><dt>Follow-ups</dt><dd>${escape(incident.postmortem.followUps || '—')}</dd></dl>`
              : '<p class="muted">No postmortem yet.</p>'
          }</article>`,
              )
              .join('')
      }</section>`,
    `<section class="trace"><h2>Where the figures come from</h2>
      <p class="muted">Each figure counts these audit entries. Read them in the console's audit log or with <code>GET /api/audit</code>, and check the chain with <code>trimtab --tenant ${escape(report.tenant.id)} audit verify</code>.</p>
      ${table(
        ['Tier', 'Type', 'Figure', 'Audit entries'],
        report.decisions.flatMap((row) =>
          DECISION_FIGURES.filter(([, pick]) => pick(row).value > 0).map(([name, pick]) => [row.tier, row.type, `${name}: ${pick(row).value}`, seqRanges(pick(row).seqs)]),
        ),
      )}</section>`,
  ];
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Evidence report ${escape(report.tenant.id)} ${escape(report.period.from)} to ${escape(report.period.to)}</title>
<style>
  body { font: 14px/1.5 system-ui, sans-serif; color: #1a1e23; background: #fff; max-width: 980px; margin: 0 auto; padding: 24px 16px; }
  h1 { font-size: 22px; margin: 0 0 4px; } h2 { font-size: 17px; margin: 28px 0 8px; border-bottom: 1px solid #dde1e6; padding-bottom: 4px; } h3 { font-size: 14px; margin: 16px 0 6px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; } th, td { text-align: left; vertical-align: top; padding: 4px 6px; border-bottom: 1px solid #eef0f3; overflow-wrap: anywhere; }
  th { background: #f5f6f8; } code { font: 12px ui-monospace, Consolas, monospace; overflow-wrap: anywhere; }
  .muted { color: #5f6873; } .ok { color: #157f3c; font-weight: 600; } .broken { color: #b42318; font-weight: 600; }
  dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 0; } dt { font-weight: 600; } dd { margin: 0; white-space: pre-wrap; }
  @media print { body { padding: 0; } section { break-inside: avoid-page; } .trace { break-before: page; } }
</style>
</head>
<body>
${sections.join('\n')}
</body>
</html>
`;
}
