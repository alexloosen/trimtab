import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { claimNextQueuedRun, createRun, interruptRunningRuns } from '@trimtab/db';
import { chromium } from 'playwright-core';
import { SESSION_COOKIE } from '../../server/src/routes/auth.ts';
import { hashToken, newToken } from '../../server/src/services/secrets.ts';
import { apiClient, TEST_SETUP, useTestApp } from '../../server/test/helpers.ts';

// Run separately from the API suite. Both reset the same disposable Postgres database.
const context = useTestApp({ consoleDir: resolve('apps/console/dist') });
const api = apiClient(context);

test('open auditor views pick up both workers and the decision within ten seconds of the first report', async t => {
  const url = await context.app.listen({ host: '127.0.0.1', port: 0 });
  const token = await api.registerAgent('ticket-worker');
  const { id } = await api.openCase('Add a date filter');
  await api.registerAgent('planner');
  await createRun(context.pool, {
    agentId: 'planner', caseId: id, task: 'Plan the date filter', startedBy: TEST_SETUP,
    workspace: null, runtime: 'codex', model: null,
  });
  await claimNextQueuedRun(context.pool, { hash: hashToken(newToken('ttr_')), expiresAt: new Date(Date.now() + 60_000) });
  await interruptRunningRuns(context.pool);
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());

  const views = [390, 1280].flatMap(width => ['home', 'cases', 'agents', 'cases/' + id].map(path => ({ width, path })));
  const pages = await Promise.all(views.map(async ({ width, path }) => {
    const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme: width === 390 ? 'dark' : 'light' });
    await page.context().addCookies([{ name: SESSION_COOKIE, value: context.sessions.auditor, url }]);
    await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
    page.setDefaultTimeout(10_000);
    await page.goto(url + '/#/' + path);
    if (path === 'agents') await page.getByText('No open runs.').waitFor();
    else await page.locator('.case-activity').getByText(/planner stopped/).waitFor();
    return page;
  }));

  async function report(executionId: string, reportedAgent: string, stage: string, waiting = false) {
    const response = await fetch(url + '/api/cases/' + id + '/external-runs', {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: JSON.stringify({ executionId, attempt: 1, sequence: waiting ? 2 : 1,
        reportedAgent, stage, status: waiting ? 'waiting' : 'running' }),
    });
    assert.equal(response.status, 200, await response.text());
  }

  const started = Date.now();
  await report('n8n:842', 'implementer', 'Editing');
  await report('n8n:843', 'reviewer', 'Reviewing');
  await api.propose(token, id);
  await report('n8n:843', 'reviewer', 'Approval', true);
  await Promise.all(pages.map(async page => {
    const status = page.locator('.case-activity');
    await status.getByText('implementer · Editing').waitFor();
    await status.getByText('reviewer · Approval').waitFor();
    await status.getByText('1 pending decision').waitFor();
    const text = await status.innerText();
    assert.match(text, /Last confirmed/);
    assert.match(text, /Waiting/);
    assert.doesNotMatch(text, /planner|Planning|Contact lost/);
    assert.equal(await status.getByRole('button').count(), 0);
  }));
  const elapsed = Date.now() - started;
  t.diagnostic(`All ${pages.length} views updated in ${elapsed} ms`);
  assert.ok(elapsed < 10_000);
  assert.deepEqual((await context.services.runs.ofCase(id)).map(run => run.status), ['interrupted']);
  assert.equal((await api.verify()).ok, true);
});
