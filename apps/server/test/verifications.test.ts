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
