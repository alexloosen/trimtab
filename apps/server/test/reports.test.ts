import assert from 'node:assert/strict';
import { beforeEach, test } from 'node:test';
import type { AuditEntry, IncidentDetail, Report } from '@trimtab/core';
import { apiClient, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

const today = new Date().toISOString().slice(0, 10);
const report = (query: string, who: 'auditor' | 'anonymous' | 'approver' = 'auditor') => api.inject({ method: 'GET', url: `/api/reports?${query}` }, who);

beforeEach(async () => {
  const token = await api.registerAgent('clarifier');
  const caseId = (await api.openCase()).id;
  // Let through on its own (T1), waited and approved unchanged, amended and approved, refused by the policy.
  await api.propose(token, caseId, { type: 'ticket.create' });
  const plain = await api.propose(token, caseId);
  await api.inject({ method: 'POST', url: `/api/actions/${plain.id}/approve`, payload: { revision: plain.revision } }, 'approver');
  const amended = await api.propose(token, caseId, { payload: { subject: 'A question', body: 'First draft.' } });
  await api.inject({ method: 'POST', url: `/api/actions/${amended.id}/amend`, payload: { payload: { subject: 'A question', body: 'Better.' } } }, 'approver');
  await api.inject({ method: 'POST', url: `/api/actions/${amended.id}/approve`, payload: { revision: 2 } }, 'approver');
  await api.proposeRaw(token, api.actionBody(caseId, { type: 'payment.card.charge' }));

  const opened = await api.inject({ method: 'POST', url: '/api/incidents', payload: { title: 'A <script> in the title', caseIds: [caseId] } }, 'approver');
  const incident = opened.json<IncidentDetail>();
  await api.inject({ method: 'POST', url: `/api/incidents/${incident.id}/resolve`, payload: { resolution: 'Done.' } }, 'approver');
  await api.inject(
    {
      method: 'POST',
      url: `/api/incidents/${incident.id}/postmortem`,
      payload: { summary: 'It went wrong.', impact: '', timeline: '', cause: 'A test.', helped: '', hurt: '', followUps: 'None.' },
    },
    'approver',
  );
});

test('a report counts decisions per tier and type, and every figure names audit entries of the right kind', async () => {
  const res = await report(`from=${today}&to=${today}`);
  assert.equal(res.statusCode, 200, res.body);
  const { report: data, sha256 } = res.json<{ report: Report; sha256: string }>();
  const row = (tier: string, type: string) => data.decisions.find((candidate) => candidate.tier === tier && candidate.type === type);
  assert.deepEqual([row('T1', 'ticket.create')?.proposed.value, row('T1', 'ticket.create')?.automatic.value], [1, 1]);
  const mail = row('T2', 'mail.send');
  assert.deepEqual(
    mail && [mail.proposed.value, mail.waited.value, mail.approvedUnchanged.value, mail.amended.value, mail.rejected.value],
    [2, 2, 1, 1, 0],
  );
  assert.equal(row('T3', 'payment.card.charge')?.refused.value, 1);

  const audit = (await api.inject({ method: 'GET', url: '/api/audit?limit=500' }, 'auditor')).json<{ entries: AuditEntry[] }>().entries;
  const kind = new Map(audit.map((entry) => [entry.seq, entry.eventType]));
  assert.ok(mail);
  assert.deepEqual(mail.proposed.seqs.map((seq) => kind.get(seq)), ['action.proposed', 'action.proposed']);
  assert.deepEqual(mail.approvedUnchanged.seqs.map((seq) => kind.get(seq)), ['action.approved']);
  assert.deepEqual(mail.amended.seqs.map((seq) => kind.get(seq)), ['action.amended']);

  assert.equal(data.audit.intact, true);
  assert.equal(data.audit.head?.seq, Math.max(...audit.filter((entry) => entry.eventType !== 'report.generated').map((entry) => entry.seq)));
  assert.deepEqual(data.agents.map((agent) => agent.id), ['clarifier']);
  assert.equal(data.incidents.length, 1);
  assert.deepEqual(data.incidents[0]?.postmortem, { summary: 'It went wrong.', cause: 'A test.', followUps: 'None.' });

  // Making it is recorded, with its hash.
  const recorded = audit.find((entry) => entry.eventType === 'report.generated');
  assert.deepEqual(recorded && [recorded.actor.id, recorded.payload.sha256, recorded.payload.format], ['auditor', sha256, 'json']);
});

test('the HTML report is self-contained, escapes what people wrote and traces the figures', async () => {
  const res = await report(`from=${today}&to=${today}&format=html`);
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /^text\/html/);
  assert.match(res.body, /^<!doctype html>/);
  assert.match(res.body, /Evidence report: Default tenant/);
  assert.match(res.body, /A &#60;script&#62; in the title/);
  assert.equal(res.body.includes('<script'), false);
  assert.match(res.body, /Where the figures come from/);
  assert.ok(res.body.includes(String(res.headers['x-report-sha256'])));
});

test('the PDF report is a PDF to download', async () => {
  const res = await report(`from=${today}&to=${today}&format=pdf`);
  assert.equal(res.statusCode, 200, res.body.slice(0, 200));
  assert.equal(res.headers['content-type'], 'application/pdf');
  assert.match(String(res.headers['content-disposition']), /attachment; filename="trimtab-report-default-\d{4}-\d\d-\d\d-to-\d{4}-\d\d-\d\d\.pdf"/);
  assert.equal(res.rawPayload.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(res.rawPayload.length > 2000);
});

test('a period without activity has no figures; periods are checked', async () => {
  const empty = (await report('from=2020-01-01&to=2020-01-31')).json<{ report: Report }>().report;
  assert.deepEqual([empty.decisions, empty.incidents, empty.limits], [[], [], []]);
  assert.equal((await report('from=2026-02-01&to=2026-01-01')).statusCode, 400);
  assert.equal((await report('from=2024-01-01&to=2025-12-31')).statusCode, 400);
  assert.equal((await report('from=2026-02-30&to=2026-03-01')).statusCode, 400);
  assert.equal((await report(`from=${today}&to=${today}`, 'anonymous')).statusCode, 401);
});
