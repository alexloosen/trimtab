import { seqRanges, type Report } from '@trimtab/core';
import PDFDocument from 'pdfkit';
import { DECISION_FIGURES } from './report-html.ts';

const MARGIN = 48;
const date = (iso: string | null) => (iso ? iso.slice(0, 16).replace('T', ' ') + ' UTC' : '—');

/**
 * The same report as a PDF (ADR 0025), for filing and sending. Text only, in the PDF standard
 * fonts, so it needs no fonts of its own; the tables are laid out by hand.
 */
export function renderReportPdf(report: Report, sha256: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A4', margin: MARGIN, info: { Title: `Evidence report ${report.tenant.id} ${report.period.from} to ${report.period.to}`, Creator: 'Trimtab' } });
  const chunks: Buffer[] = [];
  doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const width = doc.page.width - 2 * MARGIN;

  const heading = (text: string) => {
    if (doc.y > doc.page.height - MARGIN - 80) doc.addPage();
    doc.moveDown(0.8).font('Helvetica-Bold').fontSize(13).fillColor('#1a1e23').text(text, MARGIN, doc.y, { width });
    doc.moveDown(0.3).font('Helvetica').fontSize(9.5);
  };
  const subheading = (text: string) => doc.font('Helvetica-Bold').fontSize(10).fillColor('#1a1e23').text(text, MARGIN, doc.y, { width }).moveDown(0.2);
  const paragraph = (text: string, color = '#1a1e23') => doc.font('Helvetica').fontSize(9.5).fillColor(color).text(text, MARGIN, doc.y, { width }).moveDown(0.3);

  /** A table with columns of the given relative widths; rows that don't fit start a new page. */
  const table = (headers: string[], weights: number[], rows: string[][]) => {
    if (rows.length === 0) return paragraph('None in this period.', '#5f6873');
    const total = weights.reduce((sum, weight) => sum + weight, 0);
    const widths = weights.map((weight) => (weight / total) * width);
    const drawRow = (cells: string[], bold: boolean) => {
      doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(8.5);
      const height = Math.max(...cells.map((cell, i) => doc.heightOfString(cell, { width: (widths[i] ?? 0) - 6 }))) + 6;
      if (doc.y + height > doc.page.height - MARGIN) doc.addPage();
      const top = doc.y;
      let x = MARGIN;
      cells.forEach((cell, i) => {
        doc.fillColor('#1a1e23').text(cell, x + 3, top + 3, { width: (widths[i] ?? 0) - 6 });
        x += widths[i] ?? 0;
      });
      doc.moveTo(MARGIN, top + height).lineTo(MARGIN + width, top + height).strokeColor('#dde1e6').lineWidth(0.5).stroke();
      doc.x = MARGIN;
      doc.y = top + height;
    };
    drawRow(headers, true);
    for (const row of rows) drawRow(row, false);
    doc.moveDown(0.5);
  };

  const { audit } = report;
  doc.font('Helvetica-Bold').fontSize(18).text(`Evidence report: ${report.tenant.name}`, { width });
  paragraph(`${report.period.from} to ${report.period.to} · tenant ${report.tenant.id}`);
  paragraph(
    `Generated ${date(report.generatedAt)} by ${report.generatedBy.type}:${report.generatedBy.id}. Covers the audit log up to entry ` +
      `${audit.head ? `#${audit.head.seq} (${audit.head.hash})` : '— (empty)'}. Report SHA-256 ${sha256}, recorded in the audit log as report.generated.`,
    '#5f6873',
  );

  heading('Audit log integrity');
  paragraph(
    audit.intact
      ? `Intact: ${audit.entriesChecked} entries checked, matching ${audit.anchorsChecked} anchors${audit.latestAnchor ? `; the newest covers entry #${audit.latestAnchor.seq} (${date(audit.latestAnchor.anchoredAt)})` : ''}.`
      : `BROKEN: ${audit.problem ?? 'unknown problem'} (${audit.entriesChecked} entries checked).`,
    audit.intact ? '#157f3c' : '#b42318',
  );

  heading('Agents and what they may do');
  table(
    ['Agent', 'What it does', 'Status', 'May propose'],
    [2, 4, 2, 5],
    report.agents.map((agent) => [
      agent.id,
      agent.description || '—',
      agent.status + (agent.pausedReason ? `: ${agent.pausedReason}` : ''),
      agent.capabilities === null ? 'everything (the policy grants no capabilities)' : agent.capabilities.join(', ') || 'nothing',
    ]),
  );
  subheading('Budgets');
  table(['Limit'], [1], [...report.budgets.actions, ...report.budgets.cost].map((line) => [line]));

  heading('Policy');
  paragraph(`Active: ${report.policy.active ? `version ${report.policy.active.seq}, ${report.policy.active.version}` : 'none'}.`);
  table(
    ['Version', 'Activated', 'Why', 'Proposed by', 'Approved by', 'Entry'],
    [3, 2, 5, 2, 2, 1],
    report.policy.versions.map((version) => [
      `${version.seq} ${version.version}`,
      date(version.activatedAt),
      version.reason,
      version.change?.requestedBy?.id ?? `${version.activatedBy.type}:${version.activatedBy.id}`,
      version.change?.approvedBy?.id ?? '—',
      version.auditSeq ? `#${version.auditSeq}` : '—',
    ]),
  );

  heading('Decisions');
  paragraph('Actions proposed in the period, by risk tier and type, and what people decided.', '#5f6873');
  table(
    ['Tier', 'Type', 'Prop.', 'Auto', 'Refused', 'Waited', 'Approved unchanged', 'Amended', 'Rejected', 'Median min.'],
    [1, 3, 1, 1, 1.3, 1.2, 1.6, 1.3, 1.3, 1.3],
    report.decisions.map((row) => [row.tier, row.type, ...DECISION_FIGURES.map(([, pick]) => String(pick(row).value)), String(row.medianMinutesToDecision ?? '—')]),
  );
  subheading('Stricter than the rule');
  table(['Because of', 'Actions', 'Audit entries'], [3, 1, 5], report.limits.map((limit) => [limit.limitedBy, String(limit.count.value), seqRanges(limit.count.seqs)]));

  heading('Incidents');
  if (report.incidents.length === 0) paragraph('None in this period.', '#5f6873');
  for (const incident of report.incidents) {
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#1a1e23').text(incident.title, MARGIN, doc.y, { width });
    paragraph(`${incident.status} · ${incident.trigger} · opened ${date(incident.openedAt)} · resolved ${date(incident.resolvedAt)} · audit entries ${seqRanges(incident.seqs) || '—'}`, '#5f6873');
    if (incident.postmortem) {
      paragraph(`Summary: ${incident.postmortem.summary}`);
      paragraph(`Cause: ${incident.postmortem.cause}`);
      paragraph(`Follow-ups: ${incident.postmortem.followUps || '—'}`);
    } else {
      paragraph('No postmortem yet.', '#5f6873');
    }
  }

  doc.addPage();
  heading('Where the figures come from');
  paragraph(`Each figure counts these audit entries. Check the chain with: trimtab --tenant ${report.tenant.id} audit verify`, '#5f6873');
  table(
    ['Tier', 'Type', 'Figure', 'Audit entries'],
    [1, 3, 3, 6],
    report.decisions.flatMap((row) =>
      DECISION_FIGURES.filter(([, pick]) => pick(row).value > 0).map(([name, pick]) => [row.tier, row.type, `${name}: ${pick(row).value}`, seqRanges(pick(row).seqs)]),
    ),
  );

  doc.end();
  return done;
}
