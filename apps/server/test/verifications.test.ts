import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { VerificationArtifact } from '@trimtab/core';
import { apiClient, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

test('approvers and agents can record structured verification artifacts with checks, diff stats, preview URL, and screenshots; audited by hash', async () => {
  const token = await api.registerAgent('implementer');
  const opened = await api.openCase();

  // Auditors can read, not write.
  const forbidden = await api.inject(
    { method: 'POST', url: `/api/cases/${opened.id}/verifications`, payload: { kind: 'checks', status: 'passed', summary: 'All green' } },
    'auditor',
  );
  assert.equal(forbidden.statusCode, 403);

  // Agent records structured checks + touchedPaths + preview + screenshot.
  const recorded = await context.app.inject({
    method: 'POST',
    url: `/api/cases/${opened.id}/verifications`,
    headers: { authorization: `Bearer ${token}` },
    payload: {
      kind: 'checks',
      status: 'passed',
      summary: 'npm run check passed (42 tests)',
      headSha: 'a'.repeat(40),
      touchedPaths: ['src/app.ts', './docs/readme.md'],
      checks: [
        { name: 'lint', status: 'passed', command: 'npm run lint', durationMs: 1200 },
        { name: 'test', status: 'passed', command: 'npm test', durationMs: 8400, output: '42 passed, 0 failed' },
      ],
      diffStats: { filesChanged: 2, additions: 24, deletions: 5 },
      previewUrl: 'https://preview.example.test/pr-1',
      screenshots: [{ label: 'Desktop light mode', dataUrl: TINY_PNG }],
    },
  });
  assert.equal(recorded.statusCode, 201, recorded.body);
  const artifact = recorded.json<VerificationArtifact>();
  assert.equal(artifact.status, 'passed');
  assert.deepEqual(artifact.touchedPaths, ['src/app.ts', 'docs/readme.md']);
  assert.equal(artifact.checks.length, 2);
  assert.equal(artifact.screenshots.length, 1);

  const listed = await api.inject({ method: 'GET', url: `/api/cases/${opened.id}/verifications` }, 'auditor');
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.json<VerificationArtifact[]>().length, 1);

  const summary = await api.inject({ method: 'GET', url: `/api/cases/${opened.id}/verifications?summary=true` }, 'auditor');
  assert.equal(summary.statusCode, 200, summary.body);
  assert.ok(summary.body.includes('Desktop light mode'));
  assert.ok(!summary.body.includes(TINY_PNG) && !summary.body.includes('42 passed, 0 failed'));
  const detail = await api.inject({ method: 'GET', url: `/api/cases/${opened.id}/verifications?artifact=${artifact.id}` }, 'auditor');
  assert.ok(detail.body.includes(TINY_PNG));
  const audit = (await api.auditEntries()).filter((e) => e.eventType === 'verification.recorded');
  assert.equal(audit.length, 1);
  assert.equal(audit[0]?.payload.checksPassed, 2);
  assert.equal(audit[0]?.payload.touchedPathsCount, 2);
  assert.match(String(audit[0]?.payload.payloadSha256), /^[0-9a-f]{64}$/);
  assert.equal((await api.verify()).ok, true);
});

test('invalid screenshot data URLs are refused without recording anything', async () => {
  const opened = await api.openCase();
  const bad = await api.inject(
    {
      method: 'POST',
      url: `/api/cases/${opened.id}/verifications`,
      payload: {
        kind: 'screenshot',
        status: 'info',
        summary: 'Bad shot',
        screenshots: [{ label: 'XSS attempt', dataUrl: 'data:text/html;base64,PHNjcmlwdD4=' }],
      },
    },
    'approver',
  );
  assert.equal(bad.statusCode, 400);
});

test('agents can attach verification artifacts via the report_verification MCP tool', async () => {
  const token = await api.registerAgent('implementer');
  const opened = await api.openCase();
  const address = await context.app.listen({ port: 0, host: '127.0.0.1' });
  const client = new Client({ name: 'test-agent', version: '1.0.0' });
  const transport = new StreamableHTTPClientTransport(new URL(`${address}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  try {
    const tools = await client.listTools();
    assert.ok(tools.tools.some((t) => t.name === 'report_verification'));
    const res = await client.callTool({
      name: 'report_verification',
      arguments: {
        caseId: opened.id,
        kind: 'checks',
        status: 'passed',
        summary: 'All unit tests passed',
        touchedPaths: ['docs/guide.md'],
        checks: [{ name: 'unit', status: 'passed' }],
      },
    });
    assert.equal(res.isError, undefined, JSON.stringify(res));
    const list = await api.inject({ method: 'GET', url: `/api/cases/${opened.id}/verifications` }, 'auditor');
    assert.equal(list.json<VerificationArtifact[]>().length, 1);
  } finally {
    await client.close();
  }
});

test('evidence- and path-aware policy rules evaluate pr.merge using recorded verification artifacts and PR review status', async () => {
  const { parsePolicy } = await import('@trimtab/policy');
  const { createServices } = await import('../src/services/index.ts');
  const { fixedPolicy } = await import('./helpers.ts');
  const { trackPullRequest, recordAutomatedPullRequestReview } = await import('@trimtab/db');

  await api.registerAgent('release');
  await api.registerAgent('implementer');
  const opened = await api.openCase();

  const evidencePolicy = parsePolicy(`
id: evidence-e2e
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Fallback. }
rules:
  - match: policy.change
    tier: T3
    reason: Guard.
  - match: policy.change.undo
    tier: T3
    reason: Guard.
  - match: pr.open
    tier: T1
    reason: Draft PR.
  - match: pr.merge
    paths: { any: ["packages/db/migrations/**"] }
    tier: T3
    reason: Migrations always need T3 human sign-off.
  - match: pr.merge
    paths: { only: ["docs/**"] }
    evidence: { checksPassed: true, reviewerApproved: true }
    tier: T2
    decision: allow
    reason: Verified docs-only change auto-merges.
  - match: pr.merge
    tier: T2
    reason: Standard merge waits for a person.
agents:
  implementer: { may: [pr.open] }
  release: { may: [pr.merge] }
`);

  const services = createServices(context.pool, fixedPolicy(evidencePolicy));
  const headSha = 'd'.repeat(40);
  const openAction = await services.actions.propose({
    caseId: opened.id,
    agentId: 'implementer',
    type: 'pr.open',
    target: { repo: 'acme/app', base: 'main', head: 'agent/docs' },
    payload: { title: 'Update docs' },
    reason: 'Opened PR.',
  });
  await trackPullRequest(
    context.pool,
    opened.id,
    openAction.id,
    { repo: 'acme/app', number: 7, url: 'https://github.com/acme/app/pull/7', head: 'agent/docs', base: 'main', headSha },
    { type: 'system', id: 'executor' },
  );

  // 1. Before verification & review: pr.merge queues as T2.
  const first = await services.actions.propose({
    caseId: opened.id,
    agentId: 'release',
    type: 'pr.merge',
    target: { repo: 'acme/app', pr: 7, base: 'main', headSha },
    payload: {},
    reason: 'Merge attempt 1.',
  });
  assert.equal(first.status, 'queued');
  assert.equal(first.riskTier, 'T2');

  // 2. Record passing docs-only checks + automated review approval → auto-approved!
  await services.verifications.record({
    caseId: opened.id,
    kind: 'checks',
    status: 'passed',
    summary: 'Docs lint passed',
    headSha,
    touchedPaths: ['docs/guide.md'],
    by: { type: 'agent', id: 'implementer' },
  });
  await recordAutomatedPullRequestReview(
    context.pool,
    {
      repo: 'acme/app',
      number: 7,
      verdict: 'approved',
      headSha,
      summary: 'Docs look clean.',
      body: 'Approved',
      url: null,
      externalId: 'comment:701',
      actionId: openAction.id,
      agentId: 'reviewer',
    },
    { type: 'system', id: 'executor' },
  );

  const second = await services.actions.propose({
    caseId: opened.id,
    agentId: 'release',
    type: 'pr.merge',
    target: { repo: 'acme/app', pr: 7, base: 'main', headSha },
    payload: {},
    reason: 'Merge attempt 2.',
  });
  assert.equal(second.status, 'approved');
  assert.match(second.riskReason ?? '', /Verified docs-only change auto-merges/);

  // 3. Touching a DB migration escalates to T3 queue even with checks passed and review approved.
  await services.verifications.record({
    caseId: opened.id,
    kind: 'checks',
    status: 'passed',
    summary: 'Migration tests passed',
    headSha,
    touchedPaths: ['docs/guide.md', 'packages/db/migrations/099_new.sql'],
    by: { type: 'agent', id: 'implementer' },
  });
  const third = await services.actions.propose({
    caseId: opened.id,
    agentId: 'release',
    type: 'pr.merge',
    target: { repo: 'acme/app', pr: 7, base: 'main', headSha },
    payload: {},
    reason: 'Merge attempt 3.',
  });
  assert.equal(third.status, 'queued');
  assert.equal(third.riskTier, 'T3');
});
