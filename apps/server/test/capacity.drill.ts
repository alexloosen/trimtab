import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SERVER } from '@trimtab/core';
import { appendAudit, verifyAudit, withTransaction } from '@trimtab/db';
import { apiClient, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

// Run by itself. The test helper resets the disposable database before this profile.
test('profile a long case, a 100-action queue and ten viewers', async t => {
  const agent = await api.registerAgent('clarifier');
  const opened = await api.openCase();
  for (let index = 0; index < 100; index++) await api.propose(agent, opened.id, { reason: 'Question ' + index });
  await withTransaction(context.pool, async client => {
    for (let index = 0; index < 1000; index++) {
      await appendAudit(client, {
        actor: SERVER, caseId: opened.id, subject: { type: 'case', id: opened.id },
        eventType: 'case.noted', payload: { index, text: 'Synthetic note for a long case' },
      });
    }
  });
  const reads = t.mock.method(context.pool, 'query');
  async function measure(name: string, run: () => Promise<number>) {
    reads.mock.resetCalls();
    const start = performance.now();
    const cpu = process.cpuUsage();
    const bytes = await run();
    const used = process.cpuUsage(cpu);
    t.diagnostic(JSON.stringify({ name, elapsedMs: Math.round(performance.now() - start),
      processCpuMs: Math.round((used.user + used.system) / 1000), poolQueries: reads.mock.callCount(), bytes }));
  }
  async function get(url: string) {
    const response = await api.inject({ method: 'GET', url }, 'auditor');
    assert.equal(response.statusCode, 200);
    return Buffer.byteLength(response.body);
  }
  const viewers = Array.from({ length: 10 });
  await measure('two chain scans per viewer', async () => {
    await Promise.all(viewers.flatMap(() => [verifyAudit(context.pool), verifyAudit(context.pool)]));
    return 0;
  });
  await measure('shared cold status', async () => {
    await Promise.all(viewers.map(() => context.services.audit.status()));
    return 0;
  });
  await measure('shared warm status', async () => {
    await Promise.all(viewers.map(() => context.services.audit.status()));
    return 0;
  });
  for (const limit of [1000, 50]) {
    await measure('case entries ' + limit, () => get('/api/audit?caseId=' + opened.id + '&limit=' + limit + '&order=desc'));
  }
  for (const copies of [2, 1]) {
    await measure('queue requests per viewer ' + copies, async () => {
      const sizes = await Promise.all(Array.from({ length: viewers.length * copies }, () => get('/api/actions?status=queued')));
      return sizes.reduce((total, size) => total + size, 0);
    });
  }

  // Alternate request patterns so the entire second group does not get a warmer database.
  const delays = { previous: [] as number[], shared: [] as number[] };
  for (let trial = 0; trial < 5; trial++) {
    for (const mode of ['previous', 'shared'] as const) {
      const action = await api.propose(agent, opened.id, { reason: 'Delay sample ' + mode + trial });
      const approval = await api.inject({
        method: 'POST', url: '/api/actions/' + action.id + '/approve', payload: { revision: action.revision },
      }, 'approver');
      assert.equal(approval.statusCode, 200, approval.body);
      const polling = viewers.map(async () => {
        const queue = () => get('/api/actions?status=queued');
        if (mode === 'previous') {
          await Promise.all([queue(), queue(), verifyAudit(context.pool), verifyAudit(context.pool)]);
        } else {
          await Promise.all([queue(), context.services.audit.status()]);
        }
      });
      const [executed] = await Promise.all([context.services.execution.runOnce(), ...polling]);
      assert.ok(executed?.execution && executed.decision);
      assert.equal(executed.id, action.id);
      assert.equal(executed.status, 'executed');
      delays[mode].push(Date.parse(executed.execution.startedAt) - Date.parse(executed.decision.at));
    }
  }
  t.diagnostic(JSON.stringify({ approvalToClaimMs: delays }));
});
