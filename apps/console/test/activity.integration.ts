import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { resolve } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { claimNextQueuedRun, createRun, interruptRunningRuns, recordAutomatedPullRequestReview, trackPullRequest } from '@trimtab/db';
import { chromium } from 'playwright-core';
import { loadConfig } from '../../server/src/config.ts';
import { SESSION_COOKIE } from '../../server/src/routes/auth.ts';
import { hashToken, newToken } from '../../server/src/services/secrets.ts';
import { apiClient, TEST_SETUP, useTestApp } from '../../server/test/helpers.ts';

// Run separately from the API suite. Both reset the same disposable Postgres database.
const config = loadConfig({});
const reads: string[] = [];
const workflows = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  reads.push(request.method + ' ' + url.pathname);
  const parent = { id: 'checklist', name: 'Release checklist', active: false, nodes: [
    { id: 'start', name: 'Review requested', type: 'n8n-nodes-base.webhook', parameters: { path: 'private-route' } },
  ] };
  if (request.headers['x-n8n-api-key'] !== 'fixture-read-key') return response.writeHead(403).end();
  response.setHeader('content-type', 'application/json');
  response.end(JSON.stringify(url.pathname === '/api/v1/workflows' ? { data: [parent] } : parent));
});
before(async () => {
  workflows.listen(0, '127.0.0.1');
  await once(workflows, 'listening');
  const address = workflows.address();
  assert.ok(address && typeof address !== 'string');
  config.n8nDiscovery = { url: 'http://127.0.0.1:' + address.port, apiKey: 'fixture-read-key' };
});
after(() => workflows.close());
const context = useTestApp({ config, consoleDir: resolve('apps/console/dist') });
const api = apiClient(context);
let url: string;
beforeEach(async () => {
  url ??= await context.app.listen({ host: '127.0.0.1', port: 0 });
});

test('open auditor views pick up both workers and the decision within ten seconds of the first report', async t => {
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
    const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme: width === 390 ? 'dark' : 'light',
      reducedMotion: 'no-preference' });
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
    const title = page.locator('.case-signals').first();
    await title.getByText('Editing', { exact: true }).waitFor();
    assert.match(await title.innerText(), /Open[\s\S]*Editing[\s\S]*Waiting for decision/);
    assert.equal(await title.locator('.step-motion').count(), 1);
    assert.ok(await title.evaluate(element => element.getAnimations({ subtree: true }).length > 0));
    const text = await status.innerText();
    assert.match(text, /Last confirmed/);
    assert.match(text, /Waiting/);
    assert.doesNotMatch(text, /planner|Planning|Contact lost/);
    assert.equal(await status.getByRole('button').count(), 0);
  }));
  const elapsed = Date.now() - started;
  t.diagnostic(`All ${pages.length} views updated in ${elapsed} ms`);
  assert.ok(elapsed < 10_000);
  for (const [index, page] of pages.entries()) {
    if (views[index]?.path !== 'cases/' + id) continue;
    const history = page.getByRole('region', { name: 'Work history' });
    await history.getByText(/reviewer · waiting/).waitFor();
    assert.match(await history.innerText(), /planner · Started.*planner · interrupted.*implementer · Editing.*reviewer · Reviewing.*reviewer · waiting/s);
  }
  assert.deepEqual((await context.services.runs.ofCase(id)).map(run => run.status), ['interrupted']);
  assert.equal((await api.verify()).ok, true);
});

test('the open inbox follows review and a change request settles the exact merge on the case', async t => {
  const { id } = await api.openCase('Export dates');
  for (const agent of ['implementer', 'reviewer', 'release']) await api.registerAgent(agent);
  const repo = 'example/app';
  const headSha = 'a'.repeat(40);
  const target = { repo, base: 'main', head: 'agent/export' };
  const opened = await context.services.actions.propose({
    caseId: id, agentId: 'implementer', type: 'pr.open', target, payload: { title: 'Export dates' }, reason: 'Publish changes',
  });
  await context.services.execution.drain();
  const by = { type: 'system', id: 'executor' } as const;
  await trackPullRequest(context.pool, id, opened.id, {
    ...target, number: 7, headSha, url: 'https://github.com/example/app/pull/7',
  }, by);
  await createRun(context.pool, {
    agentId: 'reviewer', caseId: id, task: 'Review the export', startedBy: TEST_SETUP,
    workspace: null, runtime: 'codex', model: null,
  });
  await claimNextQueuedRun(context.pool, { hash: hashToken(newToken('ttr_')), expiresAt: new Date(Date.now() + 60_000) });
  const merge = await context.services.actions.propose({
    caseId: id, agentId: 'release', type: 'pr.merge', target: { repo, base: target.base, pr: 7, headSha },
    payload: {}, reason: 'Review the change',
  });
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' });
  await page.context().addCookies([{ name: SESSION_COOKIE, value: context.sessions.approver, url }]);
  await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  page.setDefaultTimeout(10_000);
  await page.goto(url + '/#/inbox');
  await page.getByText('Nothing waits for you.').waitFor();
  await recordAutomatedPullRequestReview(context.pool, {
    repo, number: 7, headSha, verdict: 'approved', agentId: 'reviewer', actionId: opened.id,
    summary: 'Ready', body: 'Ready', externalId: 'review:1', url: null,
  }, by);
  await interruptRunningRuns(context.pool);
  await page.getByLabel('Decision note or requested changes').fill('Please include empty dates.');
  await page.getByRole('button', { name: 'Request changes' }).click();
  await page.getByText('Nothing waits for you.').waitFor();
  await page.goto(url + '/#/cases/' + id);
  await page.locator('.case-signals').getByText('Changes requested').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Authorize merge' }).count(), 0);
  const result = await context.services.actions.get(merge.id);
  assert.equal(result.status, 'rejected');
  assert.equal(result.decision?.by.id, 'approver');
  assert.equal((await api.verify()).ok, true);
});

test('a registered worker passes the credential check without opening a ticket or revealing its token again', async t => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'dark' });
  await page.context().addCookies([{ name: SESSION_COOKIE, value: context.sessions.admin, url }]);
  await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  page.setDefaultTimeout(6000);
  await page.goto(url + '/#/settings/workflows');
  const open = page.getByRole('button', { name: 'Connect a worker' });
  await open.click();
  const setup = page.getByRole('region', { name: 'Connect a worker' });
  await setup.getByLabel('New worker ID').fill('ticket-reviewer');
  await setup.getByRole('button', { name: 'Register worker' }).click();
  const token = await setup.locator('.secret-value').innerText();
  await setup.getByRole('button', { name: 'Done' }).click();
  await setup.getByRole('tab', { name: 'Direct worker' }).click();
  await setup.getByRole('region', { name: 'Worker instructions' }).getByText('default/ticket-reviewer', { exact: true }).waitFor();
  const check = (worker: string) => fetch(url + '/api/external-runs/capabilities', {
    headers: { authorization: 'Bearer ' + token, 'x-trimtab-worker': worker },
  });
  assert.equal((await check('default/other')).status, 403);
  const result = await check('default/ticket-reviewer');
  assert.equal(result.status, 200);
  const identity = await result.json() as { reporterId: string };
  assert.equal(identity.reporterId, 'ticket-reviewer');
  await page.reload();
  await open.click();
  await setup.getByLabel('Worker credential').selectOption('ticket-reviewer');
  await setup.getByText('Download credential check').waitFor();
  assert.equal(await page.locator('.secret-value').count(), 0);
  assert.ok(!(await page.locator('main').innerText()).includes(token));
  assert.ok(!JSON.stringify(await api.auditEntries()).includes(token));
  assert.deepEqual(await context.services.cases.list(), []);
  assert.equal((await api.verify()).ok, true);
});

test('a discovered trigger reaches the case only after a worker check and explicit activation', async t => {
  const token = await api.registerAgent('checklist-worker');
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 }, colorScheme: 'light' });
  await page.context().addCookies([{ name: SESSION_COOKIE, value: context.sessions.admin, url }]);
  await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  page.setDefaultTimeout(10_000);
  await page.goto(url + '/#/settings/workflows');
  const panel = page.getByRole('region', { name: 'Existing n8n steps' });
  await panel.getByRole('button', { name: 'Discover workflows' }).press('Enter');
  await panel.getByRole('combobox', { name: 'Workflow', exact: true }).selectOption('checklist');
  await panel.getByRole('combobox', { name: 'Workflow step', exact: true }).selectOption('start');
  assert.equal(await panel.getByLabel('What should Trimtab do?').locator('option').count(), 1);
  await panel.getByLabel('Reporting worker').selectOption('checklist-worker');
  await panel.getByLabel('Ticket step key').fill('intake');
  await panel.getByText('Save draft').press('Enter');
  await panel.getByText('Draft', { exact: true }).waitFor();
  const [link] = (await context.services.workflowSteps.overview()).links;
  assert.ok(link);
  const endpoint = url + '/api/workflow-steps/' + link.id;
  const headers = { authorization: 'Bearer ' + token, 'x-trimtab-worker': 'default/checklist-worker' };
  const check = await fetch(endpoint + '/probe', { method: 'POST', headers });
  assert.equal(check.status, 200);
  await panel.getByText('Test passed', { exact: true }).waitFor();
  await panel.getByRole('button', { name: 'Activate step' }).press('Enter');
  await panel.getByText('Active', { exact: true }).waitFor();
  assert.deepEqual(await context.services.cases.list(), []);
  const start = await fetch(endpoint + '/start', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ externalRef: 'review:41', title: 'Review release notes', execution: '17', workflow: 'checklist' }) });
  assert.equal(start.status, 200);
  await panel.getByText('Observed', { exact: true }).waitFor();
  await panel.getByRole('link', { name: 'Open latest case' }).click();
  await page.getByText('Review release notes', { exact: true }).first().waitFor();
  assert.deepEqual(reads, ['GET /api/v1/workflows', ...Array<string>(4).fill('GET /api/v1/workflows/checklist')]);
  assert.doesNotMatch(JSON.stringify(await api.auditEntries()), /private-route|fixture-read-key/);
  assert.equal((await api.verify()).ok, true);
});

test('a project operator follows the stop through approval, acknowledgement and confirmation on the case', async t => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const token = await api.registerAgent('ticket-worker');
  const { id } = await api.openCase('Check the branch for this build');
  const base = url + '/api/cases/' + id;
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const grant = await fetch(base + '/external-claims', { method: 'POST', headers,
    body: JSON.stringify({ step: 'implementation', executionId: 'n8n:70', attempt: 1, requestRevision: 7,
      controls: { stop: true }, source: { scheduler: 'n8n', trigger: 'schedule', intervalMinutes: 5,
        worker: 'Ticket bridge', queue: 'Candidates', excludedLabels: ['busy'], requiredLabel: 'ready' } }) });
  assert.equal(grant.status, 200);
  const { externalRunId } = await grant.json() as { externalRunId: string };
  const attempt = base + '/external-runs/' + externalRunId;
  const operator = await browser.newPage({ viewport: { width: 390, height: 900 }, colorScheme: 'dark' });
  operator.setDefaultTimeout(12_000);
  await operator.context().addCookies([{ name: SESSION_COOKIE, value: context.sessions.approver, url }]);
  await operator.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  await operator.goto(url + '/#/cases/' + id);
  const current = operator.getByRole('region', { name: 'Current activity' });
  await current.getByRole('button', { name: 'Request stop' }).press('Enter');
  const dialog = operator.getByRole('dialog');
  await dialog.getByLabel('Reason for stopping').fill('Check the branch before editing');
  await dialog.getByRole('button', { name: 'Request stop' }).click();
  await operator.getByText('Command queued for approval.').waitFor();
  await operator.goto(url + '/#/home');
  await operator.getByRole('link', { name: 'Open next decision' }).click();
  await operator.locator('.action-card').getByText(/implementation.*Request 7.*Attempt 1/).waitFor();
  const approval = operator.waitForResponse(response => response.url().endsWith('/approve'));
  await operator.locator('.action-card').getByRole('button', { name: 'Approve', exact: true }).click();
  assert.equal((await approval).status(), 200);
  // The disposable server leaves background jobs disabled. Advance the real executor once after approval.
  assert.equal((await context.services.execution.runOnce())?.status, 'executed');
  await current.getByText('Stop requested', { exact: true }).waitFor();
  const response = await fetch(attempt + '/command', { headers });
  const { command } = await response.json() as { command: { actionId: string } };
  for (const status of ['acknowledged', 'confirmed']) {
    const receipt = await fetch(attempt + '/receipt', { method: 'POST', headers,
      body: JSON.stringify({ actionId: command.actionId, status }) });
    assert.equal(receipt.status, 200);
    await current.getByText('Stop ' + status, { exact: true }).waitFor();
    if (status === 'acknowledged') await current.getByText(/Outcome unknown/).waitFor();
  }
  await current.getByText('Cancelled', { exact: true }).waitFor();
  const history = operator.getByRole('region', { name: 'Work history' });
  await history.getByRole('button', { name: /My decisions/ }).click();
  await history.getByText('approver · n8n:70 · Check the branch before editing', { exact: true }).waitFor();
  await history.getByText('Approved · Request worker stop').waitFor();
  assert.equal((await api.verify()).ok, true);
});

test('a hold from the case survives reload, blocks the next poll and remains in my decisions', async t => {
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  t.after(() => browser.close());
  const token = await api.registerAgent('ticket-worker');
  const { id: ticket } = await api.openCase('Check a ticket that remains eligible');
  const base = url + '/api/cases/' + ticket;
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  async function poll(executionId: string, requestRevision: number) {
    const response = await fetch(base + '/external-claims', {
      method: 'POST', headers,
      body: JSON.stringify({ step: 'implementation', executionId, attempt: 1, requestRevision,
        source: { scheduler: 'n8n', trigger: requestRevision === 1 ? 'schedule' : 'manual', intervalMinutes: 5,
          worker: 'Ticket bridge', queue: requestRevision === 1 ? 'Candidates' : 'Immediate', excludedLabels: ['in-progress'],
          ...(requestRevision === 1 && { requiredLabel: 'ready' }) } }),
    });
    assert.equal(response.status, 200);
    return (await response.json() as { outcome: string }).outcome;
  }
  assert.equal(await poll('n8n:900', 1), 'start');
  const operator = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: 'light' });
  operator.setDefaultTimeout(10_000);
  await operator.context().addCookies([{ name: SESSION_COOKIE, value: context.sessions.approver, url }]);
  await operator.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  await operator.goto(url + '/#/cases/' + ticket);
  const dialog = operator.getByRole('dialog');
  const history = operator.getByRole('region', { name: 'Work history' });
  const activity = operator.getByRole('region', { name: 'Current activity' });
  const auditor = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'dark' });
  auditor.setDefaultTimeout(10_000);
  await auditor.context().addCookies([{ name: SESSION_COOKIE, value: context.sessions.auditor, url }]);
  await auditor.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort());
  await auditor.goto(url + '/#/home');
  const openRun = auditor.getByRole('region', { name: 'External activity' });
  await openRun.getByText(/Scheduled.*n8n.*Ticket bridge.*Request 1/).waitFor();
  await history.getByText('Scheduled · n8n → Ticket bridge · Request 1').waitFor();
  await activity.getByText('What happens on the next poll?').click();
  assert.match(await activity.innerText(), /Candidates.*required the label ready/s);
  const setHold = async (label: string, reason: string) => {
    await operator.getByRole('button', { name: label }).click();
    await dialog.getByLabel('Reason for this change').fill(reason);
    await dialog.getByRole('button', { name: label }).click();
    await history.getByText(reason).waitFor();
  };
  await setHold('Pause new starts', 'Inspect before another poll');
  await auditor.getByText('New starts paused · implementation').waitFor();
  await openRun.getByText('Running', { exact: true }).waitFor();
  assert.equal(await auditor.getByRole('button', { name: /Resume new starts|Stop run/ }).count(), 0);
  await operator.reload();
  await history.getByRole('button', { name: /My decisions/ }).click();
  await history.getByText('Inspect before another poll').waitFor();
  const stopped = await fetch(base + '/external-runs', {
    method: 'POST', headers,
    body: JSON.stringify({ executionId: 'n8n:900', attempt: 1, sequence: 2, status: 'failed' }),
  });
  assert.equal(stopped.status, 200);
  assert.equal(await poll('n8n:901', 2), 'needs_reconciliation');
  await setHold('Resume new starts', 'The source execution is stopped');
  assert.equal(await poll('n8n:902', 2), 'start');
  assert.equal(await poll('n8n:903', 2), 'already_running');
  await operator.reload();
  await history.getByText('Manual · n8n → Ticket bridge · Request 2').waitFor();
  await openRun.getByText(/Manual.*n8n.*Ticket bridge.*Request 2/).waitFor();
  assert.doesNotMatch(await openRun.innerText(), /Request 1|Scheduled/);
  assert.equal(await auditor.getByText('New starts paused · implementation').count(), 0);
  await activity.getByText('What happens on the next poll?').click();
  assert.match(await activity.innerText(), /Immediate without a required label/);
  assert.doesNotMatch(await activity.innerText(), /Candidates/);
  assert.equal((await api.verify()).ok, true);
});
