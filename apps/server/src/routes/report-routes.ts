import { actorOf } from '@trimtab/core';
import type { FastifyPluginAsync } from 'fastify';
import { renderReportHtml } from '../reports/report-html.ts';
import { renderReportPdf } from '../reports/report-pdf.ts';
import type { ReportFormat } from '../services/index.ts';
import { humanOf, requireRole, servicesOf } from './auth.ts';

interface ReportQuery {
  from: string;
  to: string;
  format?: ReportFormat;
}

const REPORT_QUERY = {
  type: 'object',
  required: ['from', 'to'],
  additionalProperties: false,
  properties: {
    from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    format: { type: 'string', enum: ['json', 'html', 'pdf'] },
  },
} as const;

/**
 * Evidence reports (ADR 0025), for auditors and everyone above: as JSON, a printable HTML page or a
 * PDF. Each one is recorded in the audit log with its hash.
 */
export const reportRoutes: FastifyPluginAsync = async (api) => {
  api.get<{ Querystring: ReportQuery }>('/reports', { onRequest: requireRole('auditor'), schema: { querystring: REPORT_QUERY } }, async (request, reply) => {
    const format = request.query.format ?? 'json';
    const { report, sha256 } = await servicesOf(request).reports.generate({ from: request.query.from, to: request.query.to }, format, actorOf(humanOf(request).user));
    const name = `trimtab-report-${report.tenant.id}-${report.period.from}-to-${report.period.to}`;
    reply.header('cache-control', 'no-store').header('x-report-sha256', sha256);
    if (format === 'html') return reply.type('text/html; charset=utf-8').send(renderReportHtml(report, sha256));
    if (format === 'pdf') {
      return reply
        .type('application/pdf')
        .header('content-disposition', `attachment; filename="${name}.pdf"`)
        .send(await renderReportPdf(report, sha256));
    }
    return { report, sha256 };
  });
};
