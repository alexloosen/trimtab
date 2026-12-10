import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import type { ContextPack } from '@trimtab/core';
import { createServices, DEFAULT_RUNNER_OPTIONS } from '../src/services/index.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';
import { ScriptedLauncher, testRole } from './scripted-launcher.ts';

const context = useTestApp();
const api = apiClient(context);
const runsDir = mkdtempSync(join(tmpdir(), 'trimtab-ctx-runs-'));
after(() => rmSync(runsDir, { recursive: true, force: true }));

test('admins publish versioned context packs and archive them; auditors read only; all changes are audited', async () => {
  const denied = await api.inject(
    { method: 'POST', url: '/api/context-packs', payload: { name: 'agents-md', content: 'Follow strict TypeScript.' } },
    'approver',
  );
  assert.equal(denied.statusCode, 403);

  const v1Res = await api.inject(
    {
      method: 'POST',
      url: '/api/context-packs',
      payload: { name: 'agents-md', description: 'Core rules', content: 'Rule 1: Always add tests.' },
    },
    'admin',
  );
  assert.equal(v1Res.statusCode, 201, v1Res.body);
  const v1 = v1Res.json<ContextPack>();
  assert.equal(v1.version, 1);
  assert.equal(v1.active, true);
  assert.match(v1.sha256, /^[0-9a-f]{64}$/);

  const v2Res = await api.inject(
    {
      method: 'POST',
      url: '/api/context-packs',
      payload: { name: 'agents-md', description: 'Updated rules', content: 'Rule 1: Always add tests.\nRule 2: Keep functions small.' },
    },
    'admin',
  );
  assert.equal(v2Res.statusCode, 201, v2Res.body);
  const v2 = v2Res.json<ContextPack>();
  assert.equal(v2.version, 2);
  assert.notEqual(v2.sha256, v1.sha256);

  const activeOnly = (await api.inject({ method: 'GET', url: '/api/context-packs' }, 'auditor')).json<ContextPack[]>();
  assert.equal(activeOnly.length, 1);
  assert.equal(activeOnly[0]?.version, 2);

  const allVersions = (await api.inject({ method: 'GET', url: '/api/context-packs?all=true' }, 'auditor')).json<ContextPack[]>();
  assert.equal(allVersions.length, 2);

  const archived = await api.inject({ method: 'DELETE', url: '/api/context-packs/agents-md' }, 'admin');
  assert.equal(archived.statusCode, 200);
  assert.equal(archived.json<ContextPack>().active, false);

  const audit = (await api.auditEntries()).filter((e) => e.eventType.startsWith('context_pack.'));
  assert.deepEqual(
    audit.map((e) => e.eventType),
    ['context_pack.published', 'context_pack.published', 'context_pack.archived'],
  );
  assert.equal((await api.verify()).ok, true);
});

test('managed agent runs automatically inject active project context packs and record their versions in the audit log', async () => {
  await api.registerAgent('planner');
  const launcher = new ScriptedLauncher();
  launcher.script = async () => ({ result: 'Planned.' });
  const services = createServices(context.pool, fixedPolicy(context.policy), {
    runner: {
      ...DEFAULT_RUNNER_OPTIONS,
      launchers: [launcher],
      roles: new Map([['planner', testRole('planner')]]),
      runsDir,
      onError: (err) => assert.fail(String(err)),
    },
  });

  const published = await services.contextPacks.publish({
    name: 'agents-md',
    content: 'Use strict TypeScript and never swallow errors.',
    by: { type: 'human', id: 'admin' },
  });
  // Repo-scoped pack for a different repo must not be injected into non-workspace runs.
  await services.contextPacks.publish({
    name: 'other-repo-rules',
    repo: 'other/repo',
    content: 'Secret repo-only guideline.',
    by: { type: 'human', id: 'admin' },
  });

  const opened = await api.openCase();
  const run = await services.runs.start({
    caseId: opened.id,
    agentId: 'planner',
    task: 'Write an implementation plan.',
    by: { type: 'human', id: 'approver' },
  });
  await services.runs.settled();

  assert.equal(launcher.launches.length, 1);
  const prompt = launcher.launches[0]!.prompt;
  assert.match(prompt, /Shared project guidelines/);
  assert.match(prompt, /Use strict TypeScript and never swallow errors\./);
  assert.doesNotMatch(prompt, /Secret repo-only guideline\./);

  assert.deepEqual(run.contextVersions, [
    { name: 'agents-md', version: 1, sha256: published.sha256, repo: null },
  ]);

  const requestedAudit = (await api.auditEntries()).find((e) => e.eventType === 'agent.run_requested' && e.subject.id === run.id);
  assert.deepEqual(requestedAudit?.payload.contextVersions, [
    { name: 'agents-md', version: 1, sha256: published.sha256, repo: null },
  ]);
});
