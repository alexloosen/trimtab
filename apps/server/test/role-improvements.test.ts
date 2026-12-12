import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  diffAmendedFields,
  draftRoleImprovement,
  extractCorrectionPatterns,
  type Action,
  type AuditEntry,
  type RoleImprovementOverview,
  type RoleImprovementProposal,
} from '@trimtab/core';
import { DEFAULT_SETTINGS_OPTIONS } from '../src/services/settings-service.ts';
import { apiClient, useTestApp } from './helpers.ts';

const BASE_ROLE_MD = `---
description: Asks customers clarifying questions
tools:
  - Read
---
You clarify incoming requests before implementation starts.
`;

const context = useTestApp({
  settings: {
    ...DEFAULT_SETTINGS_OPTIONS,
    baseline: {
      ...DEFAULT_SETTINGS_OPTIONS.baseline,
      roles: new Map([['clarifier', BASE_ROLE_MD]]),
    },
  },
});
const api = apiClient(context);

test('extractCorrectionPatterns groups amendments and rejections and drafts clean role Markdown', () => {
  const fields = diffAmendedFields(
    { target: { to: 'a@example.com' }, payload: { subject: 'Question', body: 'Hello' } },
    { target: { to: 'a@example.com' }, payload: { subject: 'Question', body: 'Hello — please include order ID' } },
  );
  assert.deepEqual(fields, ['payload.body']);

  const patterns = extractCorrectionPatterns([
    {
      actionId: '00000000-0000-4000-8000-000000000001',
      caseId: '00000000-0000-4000-8000-000000000010',
      caseNumber: 1,
      type: 'mail.send',
      kind: 'amended',
      comment: 'Always keep customer emails under 5 lines',
      amendedFields: ['payload.body'],
      at: '2026-12-10T10:00:00.000Z',
      by: { type: 'human', id: 'approver' },
    },
    {
      actionId: '00000000-0000-4000-8000-000000000002',
      caseId: '00000000-0000-4000-8000-000000000011',
      caseNumber: 2,
      type: 'mail.send',
      kind: 'rejected',
      comment: 'Always keep customer emails under 5 lines',
      amendedFields: [],
      at: '2026-12-10T09:00:00.000Z',
      by: { type: 'human', id: 'approver' },
    },
  ]);

  assert.equal(patterns.length, 1);
  assert.equal(patterns[0]!.amendedCount, 1);
  assert.equal(patterns[0]!.rejectedCount, 1);
  assert.deepEqual(patterns[0]!.amendedFields, ['payload.body']);
  assert.match(patterns[0]!.suggestedGuideline, /Always keep customer emails under 5 lines/);

  const draft = draftRoleImprovement(BASE_ROLE_MD, patterns);
  assert.ok(draft.proposedMarkdown.startsWith('---\ndescription: Asks customers clarifying questions'));
  assert.match(draft.proposedMarkdown, /## Learned guidelines/);
  assert.match(draft.proposedMarkdown, /`mail\.send`/);
  assert.match(draft.proposedMarkdown, /TT-1, TT-2/);
  assert.equal(draft.evidenceActionIds.length, 2);

  // Drafting a second time updates the existing Learned guidelines section without duplicating the heading.
  const second = draftRoleImprovement(draft.proposedMarkdown, patterns);
  assert.equal(second.proposedMarkdown.match(/## Learned guidelines/g)?.length, 1);
});

test('recurring human corrections surface a reviewable role improvement proposal that applies on admin approval and audits every step', async () => {
  const agentToken = await api.registerAgent('clarifier');
  const c1 = await api.openCase('Customer request A');
  const c2 = await api.openCase('Customer request B');

  // Proposal 1: amended by approver (body changed).
  const p1 = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${agentToken}` },
      payload: {
        caseId: c1.id,
        type: 'mail.send',
        target: { to: 'alice@example.com' },
        payload: { subject: 'Follow up', body: 'Very long verbose email body.' },
        reason: 'Ask clarifying question.',
      },
    },
    'anonymous',
  );
  assert.equal(p1.statusCode, 201, p1.body);
  const a1 = p1.json<Action>();
  const amended = await api.inject(
    {
      method: 'POST',
      url: `/api/actions/${a1.id}/amend`,
      payload: {
        payload: { subject: 'Follow up', body: 'Could you share your order ID?' },
        comment: 'Keep customer emails concise and direct',
      },
    },
    'approver',
  );
  assert.equal(amended.statusCode, 200, amended.body);

  // Proposal 2: rejected by approver with feedback.
  const p2 = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${agentToken}` },
      payload: {
        caseId: c2.id,
        type: 'mail.send',
        target: { to: 'bob@example.com' },
        payload: { subject: 'Follow up', body: 'Another long draft.' },
        reason: 'Ask clarifying question.',
      },
    },
    'anonymous',
  );
  assert.equal(p2.statusCode, 201, p2.body);
  const a2 = p2.json<Action>();
  const rejected = await api.inject(
    {
      method: 'POST',
      url: `/api/actions/${a2.id}/reject`,
      payload: { revision: a2.revision, comment: 'Keep customer emails concise and direct' },
    },
    'approver',
  );
  assert.equal(rejected.statusCode, 200, rejected.body);

  // Auditors can inspect detected correction patterns.
  const overviewRes = await api.inject({ method: 'GET', url: '/api/agents/clarifier/improvements' }, 'auditor');
  assert.equal(overviewRes.statusCode, 200, overviewRes.body);
  const overview = overviewRes.json<RoleImprovementOverview>();
  assert.equal(overview.hasRoleDefinition, true);
  assert.equal(overview.correctionCount, 2);
  assert.equal(overview.patterns.length, 1);
  assert.equal(overview.patterns[0]!.actionType, 'mail.send');
  assert.equal(overview.patterns[0]!.amendedCount, 1);
  assert.equal(overview.patterns[0]!.rejectedCount, 1);
  assert.deepEqual(overview.patterns[0]!.amendedFields, ['payload.body']);

  // Approver drafts a concrete improvement proposal.
  const proposeRes = await api.inject({ method: 'POST', url: '/api/agents/clarifier/improvements', payload: {} }, 'approver');
  assert.equal(proposeRes.statusCode, 201, proposeRes.body);
  const proposal = proposeRes.json<RoleImprovementProposal>();
  assert.equal(proposal.status, 'pending');
  assert.deepEqual(new Set(proposal.evidenceActionIds), new Set([a1.id, a2.id]));
  assert.match(proposal.proposedMarkdown, /## Learned guidelines/);
  assert.match(proposal.proposedMarkdown, /Keep customer emails concise and direct/);

  // Non-admins cannot approve role updates.
  const forbidden = await api.inject(
    { method: 'POST', url: `/api/role-improvements/${proposal.id}/approve`, payload: {} },
    'approver',
  );
  assert.equal(forbidden.statusCode, 403);

  // Admin approves: applies the role update to settings and audits role_improvement.approved.
  const approveRes = await api.inject(
    { method: 'POST', url: `/api/role-improvements/${proposal.id}/approve`, payload: { comment: 'Looks right' } },
    'admin',
  );
  assert.equal(approveRes.statusCode, 200, approveRes.body);
  const approved = approveRes.json<RoleImprovementProposal>();
  assert.equal(approved.status, 'approved');
  assert.deepEqual(approved.decidedBy, { type: 'human', id: 'admin' });
  assert.equal(approved.decisionComment, 'Looks right');

  // The updated role Markdown is now stored in Settings (`doc:role:clarifier`).
  const afterOverview = (
    await api.inject({ method: 'GET', url: '/api/agents/clarifier/improvements' }, 'auditor')
  ).json<RoleImprovementOverview>();
  assert.equal(afterOverview.currentMarkdown, proposal.proposedMarkdown);

  // Re-deciding an already approved proposal returns 409.
  const duplicate = await api.inject(
    { method: 'POST', url: `/api/role-improvements/${proposal.id}/reject`, payload: {} },
    'admin',
  );
  assert.equal(duplicate.statusCode, 409);

  // Audit log records proposed, setting.changed, and approved entries, and chain verifies.
  const auditRes = await api.inject({ method: 'GET', url: '/api/audit' }, 'auditor');
  const events = auditRes.json<{ entries: AuditEntry[] }>().entries.map((entry) => entry.eventType);
  assert.ok(events.includes('role_improvement.proposed'));
  assert.ok(events.includes('role_improvement.approved'));
  assert.ok(events.includes('setting.changed'));

  const verify = await api.inject({ method: 'GET', url: '/api/audit/verify' }, 'auditor');
  assert.equal(verify.json<{ ok: boolean }>().ok, true);
});

test('rejecting a role improvement proposal leaves the active role definition untouched', async () => {
  await api.registerAgent('clarifier');
  const customMd = `${BASE_ROLE_MD}\n## Learned guidelines\n\n- Always ask for an order number.\n`;
  const proposeRes = await api.inject(
    {
      method: 'POST',
      url: '/api/agents/clarifier/improvements',
      payload: { proposedMarkdown: customMd, summary: 'Ask for order numbers' },
    },
    'approver',
  );
  assert.equal(proposeRes.statusCode, 201, proposeRes.body);
  const proposal = proposeRes.json<RoleImprovementProposal>();

  const rejectRes = await api.inject(
    {
      method: 'POST',
      url: `/api/role-improvements/${proposal.id}/reject`,
      payload: { comment: 'Not needed for all requests' },
    },
    'admin',
  );
  assert.equal(rejectRes.statusCode, 200, rejectRes.body);
  assert.equal(rejectRes.json<RoleImprovementProposal>().status, 'rejected');

  const overview = (
    await api.inject({ method: 'GET', url: '/api/agents/clarifier/improvements' }, 'auditor')
  ).json<RoleImprovementOverview>();
  assert.equal(overview.currentMarkdown, BASE_ROLE_MD);
});
