import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { evaluate, parsePolicy } from '@trimtab/policy';
import { caseProgress, contactLost, elapsed, runningStep, type Activity } from '../src/lib/case-progress.ts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { preview, type PreviewServer } from 'vite';
import { concurrentCase, discoveryExample, externalCase, externalRun, now, publishedAttempt } from './tour-data.ts';

const original = readFileSync('policies/default.yaml', 'utf8').replaceAll('\r\n', '\n');
const filler = Array.from({ length: 100 - parsePolicy(original).rules.length }, (_, i) =>
  `  - match: fixture.action${i}\n    tier: T1\n    reason: Synthetic rule.\n`
).join('');
const source = original.replace('rules:\n', 'rules:\n' + filler);
const policy = parsePolicy(source);
const versions = [source, original].map((yaml, index) => ({
  seq: 2 - index, policyId: policy.id, version: parsePolicy(yaml).version,
  activatedAt: '2026-12-10T12:00:00Z', activatedBy: { type: 'system', id: 'cli' },
  reason: 'Synthetic policy', change: null,
}));

let browser: Browser;
let server: PreviewServer;
let url: string;
before(async () => {
  assert.equal(policy.rules.length, 100);
  browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  server = await preview({ root: 'apps/console', configFile: false, preview: { host: '127.0.0.1', port: 0 } });
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== 'string');
  url = 'http://127.0.0.1:' + address.port;
});
after(async () => {
  await browser?.close();
  await server?.close();
});

async function fixture(page: Page, role = 'admin') {
  page.on('pageerror', error => assert.fail(error.message));
  page.setDefaultTimeout(4000);
  const responses: Record<string, unknown> = {
    '/workflow-steps': { configured: false, actionTypes: [], links: [] },
    '/auth/session': { user: { displayName: 'Test operator', role }, tenant: { id: 'test', name: 'Test project' } },
    '/auth/chat-links': [],
    '/execution/holds': [], '/auth/tenants': [], '/incidents': [], '/actions': [], '/agents': [{ id: 'implementer', status: 'active', description: 'Implements changes' }],
    '/switches': { halt: null, pipeline: null }, '/audit/verify': { ok: true, checked: 1, lastHash: '12345678' },
    '/audit/status': { state: 'current', chain: { ok: true, checked: 1, lastHash: '12345678' } },
    '/ready': { ready: false, issues: ['Offline isolated runner cannot reach MCP'] },
    '/cases/export/delivery': { separate: true, events: [] }, '/cases/export/external-runs': [],
    '/cases/export/history': { steps: [], events: [] },
    '/policy': policy, '/cases': [],
    '/policy/catalog': { managedRoleIds: ['implementer', 'auditor-bot'], actionTypes: [{
      type: 'git.push', description: 'Push a branch', targetFields: ['repo', 'branch'],
      targetSchema: { properties: { repo: { type: 'string' }, branch: { type: 'string' } }, required: ['repo', 'branch'] },
    }, { type: 'mail.send', description: 'Send mail', targetFields: ['to'], reversible: false }], activeAdminCount: 2, directActivationAllowed: false },
    '/policy/shadow-report': { enabled: true, match: [], totalEvaluated: 0, totalShadowed: 0, wouldQueue: 0, wouldDeny: 0, wouldTrip: 0, byAgentAndType: [], recent: [] },
    '/policy/versions': versions, '/policy/versions/2': { ...versions[0], source }, '/policy/versions/1': { ...versions[1], source: original },
    '/policy/simulate': { activeVersion: policy.version, replayedCount: 0, unchangedCount: 0, incompleteCount: 1,
      incomplete: [{ actionId: 'old', caseId: 'export', type: 'plan.propose', reason: 'Missing changed paths.' }],
      newlyAllowed: 0, newlyDenied: 0, newlyQueued: 0, stricterCount: 0, looserCount: 0, changed: [] },
    '/policy/validate': { valid: true, version: policy.version, warnings: [], shadowedRules: [] },
  };
  const writes: string[] = [];
  await page.route('**/api/**', async route => {
    const path = new URL(route.request().url()).pathname.slice(4);
    if (path === '/policy/check') {
      const input = route.request().postDataJSON();
      return route.fulfill({ json: {
        evaluation: evaluate(policy, { ...input, reversible: true }), scope: 'branch matches agent/*', simulated: true,
        connectorId: 'outbox', missing: ['The repeat check needs the payload.'], holds: [], limits: [], shadow: true,
      } });
    }
    if (route.request().method() !== 'GET' && !['/policy/validate', '/policy/simulate'].includes(path)) writes.push(path);
    if (!(path in responses)) return route.fulfill({ status: 404, json: { error: 'Missing fixture ' + path } });
    return route.fulfill({ json: responses[path] });
  });
  return { responses, writes };
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1920]) {
    test(`a managed proposal keeps its own requester when a pipeline also runs at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page, 'auditor');
      const data = concurrentCase();
      const managed = { ...data['/cases/ticket/runs'][0], id: 'planner-1', agentId: 'planner',
        startedBy: { type: 'human', id: 'sam' }, runtime: 'codex', model: 'test-model', status: 'succeeded' };
      const proposal = { ...data['/cases/ticket/actions'][0], id: 'proposal', agentId: 'planner', runId: 'planner-1' };
      Object.assign(responses, data, {
        '/cases/ticket/runs': [managed], '/cases/ticket/actions': [proposal],
        '/cases/ticket/pipeline': { paused: false, triggers: [{ rule: 'review-plan', event: 'plan.proposed',
          agentId: 'reviewer', status: 'pending', runId: null }] },
        '/cases/ticket/history': { steps: [], events: [
          { kind: 'action.proposed', actor: { type: 'agent', id: 'planner' }, seq: 1, subjectId: 'proposal', at: now.toISOString() },
        ] },
      });
      await page.goto(url + '/#/cases/ticket');
      const history = page.getByRole('region', { name: 'Work history' });
      await history.getByText(/planner.*Proposed/).waitFor();
      assert.match(await history.innerText(), /Managed by Trimtab.*Started by sam.*codex.*test-model/s);
      assert.doesNotMatch(await history.innerText(), /No run reported|review-plan/);
      const current = page.getByRole('region', { name: 'Current activity' });
      await current.getByText('Workflow roles').press('Enter');
      assert.match(await current.innerText(), /Trimtab rule.*review-plan.*Requests reviewer.*pending/s);
      assert.deepEqual(writes, []);
    });

    test(`ticket attention distinguishes review from duplicate work and links a decision at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      await page.clock.setFixedTime(now);
      const { responses, writes } = await fixture(page, 'auditor');
      const data = concurrentCase();
      const item = { ...data['/cases'][0], repository: 'sample/game',
        attention: { failedChecks: 1, nextDecisionId: 'approval', cost: { attempts: 3, measured: 2, usd: 1.25, incomplete: true } } };
      Object.assign(responses, data, { '/cases': [item], '/actions': data['/cases/ticket/actions'] });
      await page.goto(url + '/#/home');
      const card = page.locator('.activity-case');
      await card.getByText('implementer · Editing').waitFor();
      assert.match(await card.innerText(), /Parallel review/);
      assert.match(await card.innerText(), /1 failed check/);
      assert.match(await card.innerText(), /\$1\.25.*2 of 3.*partial/i);
      assert.doesNotMatch(await card.innerText(), /Possible duplicate/);
      assert.equal(await page.getByRole('heading', { name: /Waiting for review/ }).count(), 0);
      await card.getByRole('link', { name: 'Open next decision' }).press('Enter');
      await page.locator('#decision-approval:focus').waitFor();
      responses['/cases'] = [{ ...item, externalRuns: [externalRun,
        { ...externalRun, id: 'again', executionId: 'job:2', reportedAgent: 'implementer' }] }];
      await page.goto(url + '/#/cases');
      await page.getByRole('tab', { name: /Needs attention/ }).click();
      await page.getByText(/Possible duplicate.*implementer/).waitFor();
      assert.equal(await page.getByText(/Parallel review/).count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      assert.deepEqual(writes, []);
    });

    test(`case controls explain a scoped stop and a changed lock at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      await page.clock.setFixedTime(now);
      const { responses, writes } = await fixture(page, 'approver');
      const grant = { seq: 1, at: externalRun.startedAt, actor: { type: 'agent', id: externalRun.reporterId },
        kind: 'external_run.reported', subjectId: 'external', status: 'running', step: 'implementation', requestRevision: 3,
        executionId: externalRun.executionId, source: { scheduler: 'n8n', trigger: 'schedule', intervalMinutes: 5,
          worker: 'Ticket bridge', queue: 'Candidates', requiredLabel: 'ready', excludedLabels: ['busy'] } };
      const control = { canStop: true, lockLabel: 'busy', observation: { version: 5, labels: ['busy'], at: externalRun.lastConfirmedAt } };
      const outlook = { step: grant.step, runId: 'external', revision: 3, status: 'running', same: 'already_running',
        next: 'needs_reconciliation', unresolved: false, control };
      const steps = [{ step: 'implementation', held: true, reason: 'Confirm the build', version: 1 }];
      const path = '/cases/ticket/external-runs/external/commands';
      Object.assign(responses, externalCase(), {
        '/cases/ticket/external-runs': [{ ...externalRun, control, claim: { step: grant.step, requestRevision: 3, outcome: 'start' } }],
        '/cases/ticket/history': { steps, events: [grant], outlook: [outlook] },
        '/cases/ticket/actions': [{ ...decision('publish', 'github.pr.publish'), configuredExecutor: { id: 'n8n', mode: 'real' } }],
        [path]: { id: 'worker-action', status: 'queued' },
      });
      await page.goto(url + '/#/cases/ticket');
      const current = page.getByRole('region', { name: 'Current activity' });
      await current.getByText('What happens on the next poll?').press('Enter');
      assert.match(await current.innerText(), /Missing required label.*ready/s);
      assert.match(await current.innerText(), /Blocking label.*busy/s);
      await current.getByText('Workflow roles').press('Enter');
      assert.match(await current.innerText(), /Ticket bridge.*n8n webhook.*authorization/s);
      await current.getByRole('button', { name: 'Request stop' }).press('Enter');
      const dialog = page.getByRole('dialog');
      assert.match(await dialog.innerText(), /checkpoint.*pending actions/s);
      await dialog.getByLabel('Reason for stopping').fill('Review ticket first');
      await dialog.getByRole('button', { name: 'Request stop' }).click();
      await page.getByText(/Command queued for approval/).waitFor();
      assert.deepEqual(writes, [path]);
      responses['/cases/ticket/external-runs'] = [{ ...externalRun, status: 'failed' }];
      const release = { kind: 'release_lock', version: 4, label: 'busy', state: 'confirmed',
        runId: 'external', actionId: 'earlier-repair', changedAt: externalRun.lastConfirmedAt };
      responses['/cases/ticket/history'] = { steps, events: [grant], outlook: [{ ...outlook, status: 'failed',
        next: 'start', control: { ...control, canStop: false, release } }] };
      await page.reload();
      await current.getByText('What happens on the next poll?').press('Enter');
      assert.match(await current.innerText(), /Lock repair confirmed · busy · version 4/);
      await current.getByRole('button', { name: 'Review lock repair' }).press('Enter');
      assert.match(await dialog.innerText(), /busy.*version 5/s);
      await dialog.getByLabel('Worker and destination checks').fill('Stopped and no writes found.');
      await page.route('**/api' + path, route => route.fulfill({ status: 409, json: { error: 'Lock version changed' } }));
      await dialog.getByRole('button', { name: 'Request repair' }).click();
      await dialog.getByText('Lock version changed').waitFor();
      await page.keyboard.press('Escape');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      assert.equal(await current.getByRole('button', { name: 'Request stop' }).count(), 0);
    });

    test(`the same agent role has distinct managed and reported starts at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      await page.clock.setFixedTime(now);
      const { responses, writes } = await fixture(page, 'auditor');
      const data = concurrentCase();
      const scheduled = { ...data['/cases/ticket/external-runs'][0],
        details: { runtime: 'codex', model: 'test-model', workflowId: 'queue' },
        origin: { kind: 'reported', trigger: 'schedule', scheduler: 'n8n', worker: 'Ticket bridge' },
        claim: { step: 'implementation', requestRevision: 3, outcome: 'start' },
      };
      const manual = { ...data['/cases/ticket/runs'][0], id: 'managed', agentId: 'implementer',
        status: 'running', startedBy: { type: 'human', id: 'sam' }, error: null, finishedAt: null,
        runtime: 'claude-code', model: 'managed-model' };
      Object.assign(responses, data, {
        '/cases': [{ ...data['/cases'][0], latestRun: manual, externalRuns: [scheduled] }],
        '/cases/ticket/runs': [manual], '/cases/ticket/external-runs': [scheduled],
      });
      for (const path of ['home', 'cases/ticket']) {
        await page.goto(url + '/#/' + path);
        const activity = page.locator('.case-activity');
        await activity.getByText('implementer · Editing').waitFor();
        const external = activity.locator('.activity-run').filter({ hasText: 'Editing' });
        const internal = activity.locator('.activity-run').filter({ hasText: 'Managed by Trimtab' });
        assert.match(await external.innerText(), /Scheduled.*n8n.*Ticket bridge.*Request 3.*Reported by ticket-worker/s);
        assert.doesNotMatch(await external.innerText(), /Started by|sam/);
        assert.match(await internal.innerText(), /implementer.*Managed by Trimtab.*Started by sam/s);
        assert.doesNotMatch(await internal.innerText(), /Ticket bridge|ticket-worker/);
        assert.equal(await external.getByRole('link').getAttribute('href'), scheduled.executionUrl);
        const [left, right] = await Promise.all([external.boundingBox(), internal.boundingBox()]);
        assert.ok(left && right);
        if (width === 1920 && path === 'home') assert.ok(right.x >= left.x + left.width);
        if (width === 390) assert.ok(right.y >= left.y + left.height);
        await external.locator('summary').click();
        await internal.locator('summary').click();
        assert.match(await external.innerText(), /codex.*test-model/);
        assert.match(await internal.innerText(), /managed-model/);
        assert.doesNotMatch(await internal.innerText(), /Ticket bridge|test-model/);
        assert.equal(await activity.getByRole('button').count(), 0);
        assert.ok(await activity.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
      }
      assert.deepEqual(writes, []);
    });

    test(`a manual external start and a reporting connection show their limits at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      await page.clock.setFixedTime(now);
      const { responses, writes } = await fixture(page, 'auditor');
      const source = { trigger: 'manual', scheduler: 'n8n', worker: 'Ticket bridge', intervalMinutes: 5,
        queue: 'Immediate', excludedLabels: [] };
      const manual = { ...externalRun, origin: { kind: 'reported', ...source },
        claim: { step: 'implementation', requestRevision: 2, outcome: 'start' } };
      const observation = { ...externalRun, id: 'observe', executionId: 'n8n:843', reportedAgent: 'reviewer',
        origin: { kind: 'connection', name: 'Invoice intake' } };
      Object.assign(responses, externalCase(), {
        '/cases/ticket/external-runs': [manual, observation],
        '/cases/ticket/history': {
          steps: [{ step: 'implementation', held: true, reason: 'Check the source', version: 1 }],
          events: [{ kind: 'external_run.reported', subjectId: manual.id, actor: { type: 'agent', id: manual.reporterId },
            seq: 1, at: manual.startedAt, status: 'running', step: 'implementation', requestRevision: 2, source }],
        },
      });
      await page.goto(url + '/#/cases/ticket');
      const current = page.getByRole('region', { name: 'Current activity' });
      await current.getByText('What happens on the next poll?').click({ timeout: 5000 });
      assert.doesNotMatch(await current.innerText(), /every 5 minutes|Scheduled|Started by ticket-worker/);
      const worker = current.locator('.activity-run').filter({ hasText: 'implementer' });
      const connection = current.locator('.activity-run').filter({ hasText: 'reviewer' });
      await worker.locator('summary').click({ timeout: 3000 });
      await connection.locator('summary').click({ timeout: 3000 });
      assert.match(await worker.innerText(), /Manual.*Ticket bridge.*Request 2.*requester.*implementation.*source execution/s);
      assert.match(await connection.innerText(), /Connection.*Invoice intake.*Trigger unknown.*No start check/s);
      assert.doesNotMatch(await connection.innerText(), /Ticket bridge|Request 2/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      assert.deepEqual(writes, []);
    });

    test(`a ticket explains the observed queue, trigger and grant without inventing a requester at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page, 'auditor');
      const actor = { type: 'agent', id: 'ticket-worker' };
      const request = { kind: 'external_run.reported', subjectId: 'earlier', actor, status: 'running',
        executionId: 'n8n:608', workflowId: 'queue', executionUrl: 'https://work.example.test/workflow/queue/executions/608' };
      Object.assign(responses, externalCase(), {
        '/cases/ticket/actions': [{ ...decision('publish', 'github.pr.publish'), runId: null, agentId: actor.id }],
        '/cases/ticket/history': {
          steps: [{ step: 'implementation', held: true, reason: 'Check the source', version: 1 }],
          events: [
            { ...request, stage: 'Preparing worker', step: 'implementation', requestRevision: 3,
              source: { scheduler: 'n8n', trigger: 'schedule', intervalMinutes: 5, queue: 'Candidates', worker: 'Ticket bridge',
                requiredLabel: 'ready', excludedLabels: ['in-progress', 'review', 'error'] } },
            { ...request, agent: 'planner', stage: 'Planning', runtime: 'codex', model: 'test-model' },
            { actor, kind: 'action.proposed', subjectId: 'publish', externalRunId: 'earlier' },
          ].map((event, seq) => ({ ...event, seq, at: new Date(+now - (10 - seq) * 60000).toISOString() })),
        },
      });
      await page.goto(url + '/#/cases/ticket');
      const activity = page.getByRole('region', { name: 'Current activity' });
      const feed = page.getByRole('region', { name: 'Work history' });
      await activity.getByText('What happens on the next poll?').click({ timeout: 5000 });
      assert.match(await activity.innerText(), /New starts paused.*n8n.*every 5 minutes.*Candidates.*ready.*in-progress.*review.*error/s);
      assert.match(await activity.innerText(), /Current ticket labels are unknown/);
      assert.match(await feed.innerText(), /Scheduled.*n8n.*Ticket bridge.*Request 3.*Reported by ticket-worker.*Planning.*codex.*test-model.*Proposed.*n8n:608/s);
      assert.doesNotMatch(await feed.innerText(), /Started by ticket-worker|Start time and trigger unknown/);
      assert.equal(await feed.getByRole('link').first().getAttribute('href'), request.executionUrl);
      assert.equal(await activity.getByRole('button', { name: 'Resume new starts' }).count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      assert.deepEqual(writes, []);
    });

    test(`case overview puts my decisions between agent stages at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      await page.clock.setFixedTime(now);
      const { responses, writes } = await fixture(page);
      const worker = { type: 'agent', id: 'ticket-worker' };
      const me = { type: 'human', id: 'sam' };
      const run = { kind: 'external_run.reported', subjectId: 'external', actor: worker, status: 'running' };
      const vote = { kind: 'action.approved', subjectId: 'sent', revision: 1 };
      Object.assign(responses, externalCase(), {
        '/auth/session': { user: { id: 'sam', displayName: 'Sam', role: 'approver' }, tenant: { id: 'test', name: 'Demo' } },
        '/cases/ticket/actions': [{ ...decision('sent'), status: 'executed' },
          { ...decision('next', 'demo.record'), payload: { location: { postalCode: '11111' } } }],
        '/cases/ticket/history': { steps: [], events: [
          { ...run, agent: 'planner', stage: 'Planning' },
          { kind: 'agent.run_finished', subjectId: 'earlier', actor: me, agent: 'planner', status: 'cancelled' },
          { kind: 'case.note', subjectId: 'note', actor: me, comment: 'Add a regression test' },
          { ...vote, kind: 'action.approval_recorded', actor: { type: 'human', id: 'lee' }, comment: 'First vote' },
          { ...vote, actor: me },
          { ...run, agent: 'implementer', stage: 'Editing' },
          { ...vote, subjectId: 'next', kind: 'action.amended', actor: me, comment: 'Update the address' },
        ].map((event, seq) => ({ ...event, seq, at: new Date(+now - (10 - seq) * 60000).toISOString() })) },
      });
      await page.goto(url + '/#/cases/ticket');
      const feed = page.getByRole('region', { name: 'Work history' });
      await feed.getByText('Update the address').waitFor();
      assert.match(await feed.innerText(), /planner.*First vote.*Approved.*implementer.*Update the address/s);
      assert.equal(await feed.locator('time').count(), 7);
      await feed.getByRole('button', { name: /My decisions/ }).press('Enter');
      assert.equal(await feed.locator('li').count(), 4);
      assert.match(await feed.innerText(), /Steering note.*Add a regression test/s);
      assert.match(await feed.innerText(), /Cancelled by sam/);
      assert.match(await feed.innerText(), /Approved · Send email/);
      assert.doesNotMatch(await feed.innerText(), /Planning|Editing|First vote/);
      assert.match(await feed.innerText(), /Proposed by planner/);
      await page.locator('#case-decisions').getByText('Postal code', { exact: true }).waitFor();
      assert.equal(await page.locator('.action-card pre.json, .steering-form').count(), 0);
      assert.equal(await page.getByText(/Full target and content/).count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      if (width > 1500) assert.ok(await page.locator('main').evaluate(el => el.clientWidth > 1500));
      await page.getByRole('tab', { name: /Actions & Undo/ }).click();
      await page.getByRole('textbox', { name: /Add a note/ }).waitFor();
      assert.deepEqual(writes, []);
    });
  }
}

for (const [width, colorScheme] of [[390, 'dark'], [1920, 'light']] as const) {
  test(`a direct proposal shows its place in history without implying an n8n trigger at ${width}px in ${colorScheme}`, async t => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
    t.after(() => page.close());
    const { responses, writes } = await fixture(page, 'auditor');
    const direct = { ...decision('publish', 'github.pr.publish'), runId: null, agentId: 'implementer',
      status: 'executed', caseId: 'ticket', execution: { connectorId: 'n8n' } };
    const human = { type: 'human', id: 'sam' };
    Object.assign(responses, externalCase(), {
      '/cases/ticket/external-runs': [],
      '/cases/ticket/actions': [direct, { ...direct, id: 'manual', requestedBy: human },
        { ...direct, id: 'managed', runId: 'earlier' }],
      '/cases/ticket/history': { steps: [], events: [
        { seq: 1, at: '2026-12-10T11:58:00Z', actor: human, kind: 'case.opened', subjectId: 'ticket' },
        { seq: 2, at: '2026-12-10T12:01:00Z', actor: human, kind: 'action.approved', subjectId: 'publish' },
        { seq: 3, at: '2026-12-10T12:02:00Z', actor: { type: 'system', id: 'executor' },
          kind: 'action.executed', mode: 'real', subjectId: 'publish' },
      ] },
    });
    await page.goto(url + '/#/cases/ticket');
    const feed = page.getByRole('region', { name: 'Work history' });
    await feed.getByText(/Executed ·/).waitFor();
    assert.match(await feed.innerText(), /Opened case.*implementer · Proposed.*Start time and trigger unknown.*Approved.*Executed.*Trimtab called the n8n webhook/s);
    assert.doesNotMatch(await feed.innerText(), /Scheduled|Started by n8n/);
    assert.equal(await feed.locator('time').count(), 4);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await feed.getByRole('button', { name: 'Decisions', exact: true }).click();
    assert.equal(await feed.locator('time').count(), 1);
    assert.deepEqual(writes, []);
  });
}

test('a hold targets only the reviewed step and does not claim that a running worker stopped', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'dark' });
  t.after(() => page.close());
  await page.clock.setFixedTime(now);
  const { responses, writes } = await fixture(page);
  Object.assign(responses, concurrentCase());
  const path = '/cases/ticket/step-control';
  const initial = { step: 'implementation', version: 0, held: false, reason: null };
  const changed = { ...initial, version: 1, held: true, reason: 'Investigate the checks' };
  responses[path] = changed;
  await page.goto(url + '/#/cases/ticket');
  const pause = page.getByRole('button', { name: 'Pause new starts' });
  await pause.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/Current runs, pending actions and other steps continue/).waitFor();
  await page.keyboard.press('Escape');
  assert.ok(await pause.evaluate(button => button === document.activeElement));
  assert.deepEqual(writes, []);
  await pause.click();
  await dialog.getByLabel('Reason for this change').fill(changed.reason);
  const submitted = page.waitForRequest(request => request.url().endsWith(path));
  responses['/cases/ticket/history'] = { events: [], steps: [changed] };
  await dialog.getByRole('button', { name: 'Pause new starts' }).click();
  assert.deepEqual((await submitted).postDataJSON(), { ...changed, version: 0 });
  await page.getByRole('button', { name: 'Resume new starts' }).click();
  await page.locator('.case-activity').getByText('Running', { exact: true }).waitFor();
  responses['/cases/ticket/history'] = { events: [], steps: [{ ...initial, version: 2 }] };
  await dialog.getByText(/The step changed/).waitFor({ timeout: 6500 });
  assert.ok(await dialog.getByRole('button', { name: 'Resume new starts' }).isDisabled());
  assert.deepEqual(writes, [path]);
});

test('a held step remains discoverable under Paused even when the internal pipeline is active', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  const { responses } = await fixture(page, 'auditor');
  const data = concurrentCase();
  Object.assign(responses, data, { '/cases': [{ ...data['/cases'][0], heldSteps: ['implementation'] }] });
  await page.goto(url + '/#/cases');
  await page.getByRole('tab', { name: /Paused/ }).click();
  await page.getByText('New starts paused · implementation').waitFor();
});

test('approving a commit on a tracked external PR posts one review and leaves merge authorization alone', async t => {
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, colorScheme: 'dark' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page);
  const headSha = 'a'.repeat(40);
  const pull = { id: 'one', state: 'open', repo: 'demo/app', number: 12, head: 'agent/work', base: 'main',
    headSha, events: [], url: 'https://github.com/demo/app/pull/12', createdAt: now.toISOString() };
  Object.assign(responses, externalCase(), {
    '/cases/ticket/pull-requests': [pull],
    '/cases/ticket/actions': [{ ...decision('merge', 'github.pr.merge'), caseId: 'ticket',
      target: { repo: pull.repo, pr: 12, branch: pull.head }, payload: { commit: headSha } }],
    '/catalog': [{ type: 'github.pr.merge', mode: 'real', connectorId: 'n8n' }],
    '/pull-requests/one/inspect': { pullRequest: pull, live: true, files: [], checks: [], commits: [] },
    '/pull-requests/one/review': { kind: 'review' },
  });
  await page.goto(url + '/#/cases/ticket');
  await page.getByText(/n8n executor/).waitFor();
  await page.getByText(/Trimtab calls this webhook after authorization/).waitFor({ timeout: 3500 });
  assert.equal(await page.locator('.pr-inspector').count(), 1);
  await page.getByText('Leave pull request feedback').click();
  await page.getByRole('combobox', { name: 'Review outcome' }).selectOption('approve');
  await page.getByText(/Merging requires a separate decision/).waitFor();
  assert.deepEqual(writes, []);
  const request = page.waitForRequest(req => req.url().endsWith('/one/review'));
  await page.getByRole('button', { name: 'Approve pull request' }).click();
  assert.deepEqual((await request).postDataJSON(), { verdict: 'approve', headSha, body: '' });
  await page.getByRole('button', { name: 'Authorize merge' }).waitFor();
  assert.deepEqual(writes, ['/pull-requests/one/review']);
});

test('a disconnected review clearly states where feedback will be saved', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const { responses, writes } = await fixture(page);
  const pull = { id: 'one', state: 'open', repo: 'demo/app', number: 12, head: 'agent/work', base: 'main',
    headSha: 'b'.repeat(40), events: [], url: 'https://github.com/demo/app/pull/12', createdAt: now.toISOString() };
  Object.assign(responses, externalCase(), {
    '/cases/ticket/pull-requests': [pull],
    '/pull-requests/one/inspect': { pullRequest: pull, live: false, error: null, files: [], checks: [], commits: [] },
    '/pull-requests/one/review': { kind: 'comment' },
  });
  await page.goto(url + '/#/cases/ticket');
  await page.getByText(/GitHub is not connected/).waitFor({ timeout: 3500 });
  await page.getByRole('textbox', { name: 'Review feedback' }).fill('Please check the empty state.');
  await page.getByRole('button', { name: 'Save in Trimtab' }).click();
  await page.getByText('Feedback saved in Trimtab only.').waitFor();
  assert.deepEqual(writes, ['/pull-requests/one/review']);
});

test('unconfirmed managed work never looks like a live process', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'dark' });
  t.after(() => page.close());
  const { responses } = await fixture(page);
  const data = externalCase();
  Object.assign(responses, data, { '/cases/ticket/external-runs': [], '/cases/ticket/runs': [{
    ...data['/cases/ticket/runs'][0], status: 'running', runnerState: 'unconfirmed', finishedAt: null, error: null,
  }] });
  await page.goto(url + '/#/cases/ticket');
  const status = page.locator('.case-activity');
  await status.getByText('Run unconfirmed').waitFor();
  assert.doesNotMatch(await status.innerText(), /Running|Last confirmed/);
  await page.getByRole('button', { name: 'Inspect runs' }).click();
  assert.equal(await page.getByRole('button', { name: 'Stop run' }).count(), 0);
  await page.getByRole('button', { name: 'Record cancellation' }).click();
  await page.getByRole('dialog').getByText(/cannot confirm that the process has stopped/).waitFor();
});

test('a workflow start leaves the agent unknown and an unavailable feed never looks current', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'dark' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'auditor');
  Object.assign(responses, externalCase());
  const path = '/cases/ticket/external-runs';
  const pending = Promise.withResolvers<void>();
  let status = 200;
  await page.route('**/api' + path, async route => {
    await pending.promise;
    if (status !== 200) return route.fulfill({ status, json: { error: 'Unavailable' } });
    return route.fallback();
  });
  responses[path] = [{ ...externalRun, reportedAgent: null, stage: null }];
  await page.goto(url + '/#/cases/ticket');
  await page.getByText('Loading case progress…').waitFor();
  pending.resolve();
  const activity = page.getByRole('region', { name: 'External activity' });
  await activity.getByText('Agent status unknown').waitFor();
  await page.getByRole('button', { name: 'Inspect runs' }).click();
  await page.getByText('What can start or stop this work?').click({ timeout: 3500 });
  await page.locator('.external-report').getByText(/No start check was recorded for this attempt/).waitFor();
  assert.doesNotMatch(await activity.innerText(), /implementer|planner/);
  status = 503;
  await page.getByRole('alert').filter({ hasText: /Previous reports may be out of date/ }).waitFor({ timeout: 6000 });
  await page.locator('.external-report').getByText(/Last known/).waitFor({ timeout: 1500 });
  await activity.getByText('Agent status unknown').waitFor();
  status = 403;
  await page.getByRole('alert').filter({ hasText: /permission to view external activity/ }).waitFor({ timeout: 6000 });
  assert.equal(await activity.count(), 0);
  status = 200;
  responses[path] = [{ ...externalRun, status: 'waiting', stage: 'Approval' }];
  await activity.getByText('Waiting', { exact: true }).waitFor({ timeout: 6000 });
  assert.match(await activity.innerText(), /implementer · Approval/);
  assert.equal(await page.getByText(/permission to view external activity/).count(), 0);
  assert.deepEqual(writes, []);
});

test('external reports keep a skip in history and do not hide a failure or manufacture delivery', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, colorScheme: 'light' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'auditor');
  const skip = { ...externalRun, id: 'later', executionId: 'n8n:843', status: 'skipped', reportedAgent: null,
    startedAt: null, skipReason: 'already_completed', sequence: 1 };
  Object.assign(responses, externalCase(), {
    '/cases/ticket/external-runs': [skip, { ...externalRun, status: 'failed' }],
    '/cases/ticket/delivery': { separate: true, events: [] },
    '/audit': { entries: [{ seq: 1, actor: { type: 'agent', id: 'ticket-worker' }, eventType: 'external_run.reported',
      occurredAt: now.toISOString(), subject: { type: 'external_run', id: skip.id }, payload: skip, hash: '0123456789' }] },
  });
  await page.goto(url + '/#/cases/ticket');
  const activity = page.getByRole('region', { name: 'External activity' });
  await activity.getByText('Failed', { exact: true }).waitFor();
  assert.doesNotMatch(await activity.innerText(), /skipped/i);
  await page.getByText('Awaiting implementation').waitFor();
  assert.equal(await page.getByText(/Merged · Awaiting deployment/).count(), 0);
  await page.getByRole('button', { name: 'Inspect runs' }).press('Enter');
  await page.getByText('already completed', { exact: true }).waitFor();
  await page.getByRole('tab', { name: /Timeline/ }).press('Enter');
  await page.getByText(/skipped \(already completed\)/).waitFor();
  assert.deepEqual(writes, []);
});

const deploymentFailure = ['tested', 'deployed', 'failed'].map(stage => ({
  stage, environment: 'staging', artifact: 'sha256:' + 'b'.repeat(64), commit: 'a'.repeat(40), repo: 'example/fitness', pr: 7,
}));

const activityPages = [
  ['home', 'Home'], ['cases', 'Cases'], ['agents', 'Agents'], ['cases/ticket', 'Add a date filter to workout history'],
] as const;

for (const [width, colorScheme] of [[390, 'dark'], [1280, 'light'], [390, 'light'], [1280, 'dark']] as const) {
  test(`case titles show each running step without expanding anything at ${width}px in ${colorScheme}`, async t => {
    const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme, reducedMotion: 'no-preference' });
    t.after(() => page.close());
    const { responses } = await fixture(page, 'auditor');
    const data = externalCase();
    const running = { ...externalRun, stage: 'Editing', status: 'running', lastConfirmedAt: new Date().toISOString() };
    const runs = [running, { ...running, id: 'check', stage: 'Verification', executionId: 'check:1' },
      { ...running, id: 'wait', stage: 'Approval', status: 'waiting', executionId: 'wait:1' }];
    const item = { ...data['/cases/ticket'], latestRun: null, externalRuns: runs, queuedCount: 0,
      failedCount: 0, lastActivityAt: running.lastConfirmedAt, actionCount: 0, delivery: { separate: false, events: [] } };
    const idle = Array.from({ length: 9 }, (_, i) => ({ ...item, id: 'idle-' + i,
      externalRuns: i === 0 ? [{ ...running, status: 'waiting' }] : [], title: 'Inactive ' + i }));
    Object.assign(responses, data, { '/cases': [...idle, item], '/cockpit': emptyCockpit, '/cases/ticket/external-runs': runs });
    for (const path of ['home', 'cases', 'cases/ticket']) {
      await page.goto(url + '/#/' + path);
      const strip = page.locator('.case-signals').first();
      await strip.getByText('Editing', { exact: true }).waitFor();
      assert.match(await strip.innerText(), /Open/);
      assert.equal(await strip.locator('.step-motion.step-spinner').count(), 2);
      assert.match(await strip.innerText(), /Verifying/);
      assert.ok(await strip.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
      assert.ok(await strip.evaluate(el => el.getAnimations({ subtree: true }).some(a => a instanceof CSSAnimation && a.animationName === 'turn-step')));
      if (path === 'cases') {
        assert.equal(await page.locator('tr.case-row-active').count(), 1);
      }
      if (path === 'cases/ticket') {
        assert.equal(await page.locator('.activity-run-live').count(), 2);
        assert.equal(await page.locator('.stage-step.stage-active .step-spinner').count(), 1);
      }
    }
    await page.getByRole('tab', { name: 'Runs & Pipeline' }).click();
    const strip = page.locator('.case-signals').first();
    assert.ok(await strip.isVisible());
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByRole('button', { name: 'Play activity animations' }).waitFor();
    await page.waitForFunction(() => document.documentElement.dataset.activityMotion === 'pause');
    assert.equal(await strip.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
    assert.equal(await page.locator('.case-status-card').evaluate(el => el.getAnimations({ subtree: true }).length), 0);
    await page.getByRole('button', { name: 'Play activity animations' }).first().click();
    assert.ok(await strip.evaluate(el => el.getAnimations({ subtree: true }).length > 0));
    await page.context().setOffline(true);
    await strip.getByText('Last known').waitFor();
    assert.equal(await strip.locator('.step-motion').count(), 0);
    await page.context().setOffline(false);
    await strip.getByText('Editing', { exact: true }).waitFor();
    responses['/cases/ticket/external-runs'] = runs.map(run => ({ ...run, status: 'waiting' }));
    await strip.locator('.step-motion').first().waitFor({ state: 'detached', timeout: 6500 });
  });
}

test('a later ClickUp observation flags a closed case for attention and keeps an unlinked case separate', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, colorScheme: 'light' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'auditor');
  const item = { ...externalCase()['/cases/ticket'], latestRun: null, externalRuns: [], queuedCount: 0,
    failedCount: 0, lastActivityAt: now.toISOString(), actionCount: 0, delivery: { separate: false, events: [] } };
  responses['/cases'] = [{ ...item, title: 'Closed at triage', status: 'closed', externalRef: 'clickup:43',
    ticket: { taskId: '43', listId: '14', version: 'v101', requestRevision: 2,
      status: 'To do', terminal: false, confirmedAt: new Date(Date.now() - 600000).toISOString(), closeStatus: 'Complete' } },
    { ...item, id: 'plain', title: 'Internal plan', externalRef: null }];
  await page.goto(url + '/#/cases');
  await page.getByText('Status mismatch', { exact: false }).waitFor();
  assert.equal(await page.locator('.ticket-observation').count(), 1);
  assert.match(await page.locator('.ticket-observation').innerText(), /To do · Last known/);
  await page.getByRole('tab', { name: /Needs attention/ }).click();
  await page.getByText('Closed', { exact: true }).waitFor();
  assert.equal(await page.getByRole('link', { name: /Internal plan/ }).count(), 0);
  assert.equal(await page.locator('.step-motion').count(), 0);
  assert.deepEqual(writes, []);
});

test('an earlier reply can be reviewed and closed without sending the comment again', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 900 }, colorScheme: 'dark' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'approver');
  const data = externalCase();
  const item = { ...data['/cases/ticket'], externalRef: 'clickup:43', source: 'clickup' };
  const checked = { ...item, ticket: { taskId: '43', listId: '14', version: 'v100', requestRevision: 1,
    status: 'To do', terminal: false, confirmedAt: now.toISOString(), closeStatus: 'Complete' } };
  const reply = { id: 'reply', type: 'clickup.triage.reply', caseId: 'ticket', agentId: 'triage', status: 'executed',
    target: { taskId: '43' }, payload: { kind: 'feature', comment: 'Select a date range in History.' },
    execution: { connectorId: 'n8n', result: { commentId: '84' } }, updatedAt: now.toISOString(), createdAt: now.toISOString() };
  Object.assign(responses, data, { '/cases/ticket': item, '/cases/ticket/ticket/check': checked,
    '/cases/ticket/ticket/close': { status: 'approved' }, '/cases/ticket/external-runs': [], '/cases/ticket/actions': [reply] });
  await page.goto(url + '/#/cases/ticket');
  await page.getByText('ClickUp · Status unknown').waitFor();
  await page.getByRole('button', { name: 'Review earlier reply' }).waitFor();
  responses['/cases/ticket'] = checked;
  await page.getByRole('button', { name: 'Review earlier reply' }).press('Enter');
  await page.getByText(reply.payload.comment, { exact: true }).first().waitFor();
  assert.deepEqual(writes, ['/cases/ticket/ticket/check']);
  await page.getByRole('button', { name: 'Propose closure' }).click();
  responses['/cases/ticket'] = { ...checked, status: 'closed',
    ticket: { ...checked.ticket, status: 'Complete', terminal: true },
    resolution: { actionId: 'close', reason: 'Already implemented · Instructions posted', at: now.toISOString() } };
  await page.locator('.case-signals').getByText('Closed', { exact: true }).waitFor({ timeout: 6500 });
  await page.getByText(/ClickUp · Complete/).waitFor();
  assert.deepEqual(writes, ['/cases/ticket/ticket/check', '/cases/ticket/ticket/close']);
  await page.getByText('Reopen case', { exact: true }).press('Enter');
  responses['/cases/ticket/reopen'] = { ...item, requestRevision: 2 };
  responses['/cases/ticket'] = responses['/cases/ticket/reopen'];
  await page.getByRole('button', { name: 'Reopen for new work' }).click();
  await page.locator('.case-signals').getByText('Open', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Review earlier reply' }).count(), 0);
  assert.equal(writes.at(-1), '/cases/ticket/reopen');
});

const emptyCockpit = {
  openIncidentsCount: 0, pausedAgents: [], activeRuns: [], recentRuns: [], spendTodayUsd: 0,
  dailyBudgetUsd: null, metrics: { firstPassApprovalRate: null, avgCycleTimeMinutes: null, avgCostPerMergedPrUsd: null },
};

test('a later skip leaves the merged PR visible and a deployment failure opens a linked incident for review', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'dark' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'approver');
  const merged = { repo: 'example/fitness', number: 7 };
  const skip = { ...externalRun, status: 'skipped', stage: null, reportedAgent: null,
    startedAt: null, skipReason: 'already_completed' };
  Object.assign(responses, externalCase(), {
    '/cases/ticket/external-runs': [skip], '/cases/ticket/delivery': { merged, separate: true, events: [] },
  });
  await page.goto(url + '/#/cases/ticket');
  const status = page.locator('.case-activity');
  await status.getByText('Merged · Awaiting deployment').waitFor();
  assert.match(await status.innerText(), /example\/fitness #7/);
  assert.doesNotMatch(await status.innerText(), /skipped|planner|retry|duplicate|failed/i);
  await page.getByRole('button', { name: 'Inspect runs' }).press('Enter');
  await page.getByText('already completed', { exact: true }).waitFor();
  assert.equal(await page.getByText(/Start run opens a new session/).count(), 0);
  responses['/cases/ticket/delivery'] = { merged, separate: true, events: deploymentFailure };
  await status.getByText('Merged · Deployment failed').waitFor({ timeout: 6000 });
  const recovery = status.getByRole('button', { name: 'Open recovery incident' });
  await recovery.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/Links this incident to TT-43/).waitFor();
  assert.match(await dialog.getByRole('textbox').last().inputValue(), /staging · sha256/);
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.ok(await recovery.evaluate(el => document.activeElement === el));
  assert.deepEqual(writes, []);
  await recovery.press('Enter');
  const submitted = page.waitForRequest(request => request.method() === 'POST' && request.url().endsWith('/api/incidents'));
  await page.route('**/api/incidents', route => route.fulfill({ status: 409, json: { error: 'Check the existing incident' } }));
  await dialog.getByRole('button', { name: 'Open incident' }).press('Enter');
  assert.deepEqual((await submitted).postDataJSON().caseIds, ['ticket']);
  await dialog.getByRole('alert').filter({ hasText: 'Check the existing incident' }).waitFor();
});

test('the same outstanding release and failure reach all four read-only views without suggesting a second implementation', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, colorScheme: 'light' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'auditor');
  const data = externalCase();
  const merged = { repo: 'example/fitness', number: 7 };
  const skip = { ...externalRun, status: 'skipped', reportedAgent: null, stage: null, startedAt: null, skipReason: 'already_completed' };
  Object.assign(responses, data, {
    '/cases/ticket/external-runs': [skip], '/runner': { enabled: false, roles: [] },
    '/cockpit': emptyCockpit,
  });
  for (const failed of [false, true]) {
    const delivery = { merged, separate: true, events: failed ? deploymentFailure : [] };
    responses['/cases/ticket/delivery'] = delivery;
    responses['/cases'] = [{ ...data['/cases/ticket'], latestRun: data['/cases/ticket/runs'][0], externalRuns: [],
      delivery, stage: 'Planning', lastActivityAt: now.toISOString(), queuedCount: 0, actionCount: 1, failedCount: 0 }];
    for (const [path, name] of activityPages) {
      await page.goto(url + '/#/' + path);
      await page.getByRole('heading', { level: 1, name }).waitFor();
      const status = page.locator('.case-activity');
      await status.getByText(failed ? 'Merged · Deployment failed' : 'Merged · Awaiting deployment').waitFor();
      assert.doesNotMatch(await status.innerText(), /planner|retry|duplicate|skipped/i);
      assert.equal(await status.getByRole('button').count(), 0);
      if (failed) assert.equal(await status.getByRole('link', { name: 'View incidents' }).getAttribute('href'), '#/incidents');
    }
  }
  assert.deepEqual(writes, []);
});

test('only the managed run can be stopped and the agent and pipeline controls explain their scope', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'light' });
  t.after(() => page.close());
  await page.clock.setFixedTime(now);
  const { responses, writes } = await fixture(page, 'approver');
  const data = externalCase();
  const run = { ...data['/cases/ticket/runs'][0], id: 'managed', agentId: 'planner', status: 'running', finishedAt: null, error: null };
  Object.assign(responses, data, {
    '/cases/ticket/runs': [run], '/runner': { enabled: false, roles: [] }, '/pipeline': { enabled: true },
    '/cases/ticket/pipeline': { stage: 'Planning', triggers: [{ id: 'trigger', runId: run.id, stage: 'Planning',
      status: 'started', agentId: 'planner', createdAt: run.createdAt, rule: 'plan' }] },
  });
  await page.goto(url + '/#/cases/ticket');
  const status = page.locator('.case-activity');
  await status.getByText('planner · Planning').waitFor();
  assert.match(await status.innerText(), /Managed by Trimtab/);
  assert.match(await status.innerText(), /implementer · Editing/);
  await page.getByRole('button', { name: 'Inspect runs' }).press('Enter');
  await page.getByText(/Pausing stops new pipeline runs for this case/).waitFor();
  const stop = page.getByRole('button', { name: 'Stop run' });
  assert.equal(await stop.count(), 1);
  await stop.press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/External workflows and actions already proposed are unaffected/).waitFor();
  await page.keyboard.press('Escape');
  await page.goto(url + '/#/agents');
  await page.getByRole('button', { name: 'Pause', exact: true }).press('Enter');
  await dialog.getByText(/External workflows may keep running without reporting/).waitFor();
  await page.keyboard.press('Escape');
  assert.deepEqual(writes, []);
});

test('a slow case list keeps last known data only while access is allowed and recovers on the next poll', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'light' });
  t.after(() => page.close());
  await page.clock.setFixedTime(now);
  const { responses, writes } = await fixture(page, 'auditor');
  Object.assign(responses, concurrentCase());
  const loading = Promise.withResolvers<void>();
  let code = 200;
  await page.route('**/api/cases', async route => {
    await loading.promise;
    return code === 200 ? route.fallback() : route.fulfill({ status: code, json: { error: 'Unavailable' } });
  });
  await page.goto(url + '/#/cases');
  await page.getByText('Loading case activity…').waitFor();
  loading.resolve();
  await page.getByText('implementer · Editing').waitFor();
  code = 503;
  await page.getByText('Last known · Running').waitFor({ timeout: 6000 });
  code = 403;
  await page.getByText(/permission to view case activity/).waitFor({ timeout: 6000 });
  assert.equal(await page.locator('.case-activity').count(), 0);
  code = 503;
  await page.getByText(/Previous reports may be out of date/).waitFor({ timeout: 6000 });
  assert.equal(await page.getByText(/ticket-worker/).count(), 0);
  code = 200;
  responses['/cases'] = [];
  await page.getByText('No cases yet.').waitFor({ timeout: 6000 });
  assert.deepEqual(writes, []);
});

test('an overdue worker has an unknown outcome and restart, steering and manual starts warn about duplicate work', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, colorScheme: 'dark' });
  t.after(() => page.close());
  await page.clock.setFixedTime(now);
  const { responses, writes } = await fixture(page);
  Object.assign(responses, externalCase(), {
    '/runner': { enabled: true, roles: [{ id: 'planner', description: 'Plan', assignment: { runtime: 'codex' } }],
      repos: [], runtimes: [{ id: 'codex', available: true }] },
    '/cases/ticket/external-runs': [{ ...externalRun, lastConfirmedAt: new Date(+now - 61_000).toISOString() }],
  });
  await page.goto(url + '/#/cases/ticket');
  await page.locator('.case-activity').getByText('Contact lost', { exact: true }).waitFor();
  assert.match(await page.locator('.case-activity').innerText(), /Outcome unknown/);
  await page.getByRole('tab', { name: /Actions & Undo/ }).click();
  await page.getByLabel('Optional agent role to start').selectOption('planner');
  await page.locator('.steering-form').getByText(/avoid duplicate work/).waitFor();
  await page.getByText('Restart or delete').press('Enter');
  await page.getByRole('button', { name: 'Restart case' }).press('Enter');
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/External workflows continue/).waitFor();
  await dialog.getByText(/avoid duplicate work/).waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Inspect runs' }).press('Enter');
  await page.getByText(/avoid duplicate work/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Stop run' }).count(), 0);
  responses['/cases/ticket/external-runs'] = [externalRun];
  await page.getByText(/Work is already in progress/).waitFor({ timeout: 6000 });
  assert.equal(await page.getByText(/Contact lost/).count(), 0);
  assert.deepEqual(writes, []);
});

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`two workers and a decision stay visible across all four views at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      await page.clock.setFixedTime(now);
      const { responses, writes } = await fixture(page, 'auditor');
      const data = concurrentCase();
      Object.assign(responses, data, {
        '/runner': { enabled: false, roles: [] }, '/actions': data['/cases/ticket/actions'],
        '/cockpit': { ...emptyCockpit, recentExternalRuns: [
            { ...externalRun, status: 'failed', caseNumber: 43, caseTitle: 'Earlier attempt', stage: 'Triage' },
          ] },
      });
      for (const [path, name] of activityPages) {
        await page.goto(url + '/#/' + path);
        await page.getByRole('heading', { level: 1, name }).waitFor();
        const status = page.locator('.case-activity');
        await status.getByText('implementer · Editing').waitFor();
        await status.getByText('reviewer · Approval').waitFor();
        const text = await status.innerText();
        assert.match(text, /Last confirmed 12 seconds ago/);
        assert.match(text, /16 min/);
        assert.match(text, /Waiting/);
        assert.match(text, /1 pending decision/);
        assert.doesNotMatch(text, /planner|Planning|Contact lost/);
        assert.equal(await status.getByRole('link', { name: /842/ }).getAttribute('href'),
          'https://workflows.example.org/workflow/demo/executions/842');
        assert.ok(await status.evaluate(el => el.getBoundingClientRect().right <= innerWidth && el.scrollWidth <= el.clientWidth));
        assert.equal(await page.getByRole('button', { name: /Pause(?! activity animations)|Stop run|Start run|Restart case/ }).count(), 0);
        if (path === 'home') await page.getByRole('link', { name: /Triage/ }).waitFor();
      }
      assert.deepEqual(writes, []);
    });
  }
}

for (const width of [390, 1280]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`an operator can add a gate to an idle connection and select its executor at ${width} in ${colorScheme} mode`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page);
      responses['/setup'] = { connectors: [], areas: [] };
      responses['/config'] = { mail: { smtp: {}, imap: {} }, github: { repos: [] }, system: { publicUrl: 'https://trimtab.example.org', secretsEnabled: true },
        n8n: { enabled: false, types: [], timeoutSeconds: 30, baseUrl: '' } };
      const existing = { id: 'existing', name: 'Invoice intake', reporterId: 'invoices', fields: ['region'], reference: 'number',
        title: 'label', source: 'link', status: 'observing', coverage: ['start'], openRuns: 0, pendingActions: 0 };
      responses['/workflows'] = [existing];
      await page.route('**/api/workflows/existing/add-approval', async route => {
        const write = route.request().postDataJSON();
        assert.equal(write.amount, 'total');
        assert.equal(write.revision, 'revision');
        const next = { ...existing, write, status: 'awaiting_executor' };
        responses['/workflows'] = [next];
        await route.fulfill({ json: next });
      });
      await page.goto(url + '/#/settings/workflows');
      await page.getByRole('button', { name: 'Add approval' }).press('Enter');
      await page.getByText('Save approval step').press('Enter');
      await page.getByText('Check the executor', { exact: true }).waitFor();
      await page.getByRole('navigation', { name: 'Settings sections' }).getByText('Integrations').click();
      await page.getByRole('article').filter({ hasText: 'n8n Workflows' }).getByRole('button', { name: 'Configure' }).press('Enter');
      const drawer = page.getByRole('dialog', { name: 'n8n Workflows' });
      await drawer.getByRole('tab', { name: /Action types/ }).press('Enter');
      await drawer.getByText('Add guided test ledger').press('Enter');
      await drawer.getByText('workflow.write', { exact: true }).waitFor();
      assert.equal(await drawer.getByText('Add guided test ledger').count(), 0);
      await page.keyboard.press('Escape');
      await drawer.waitFor({ state: 'hidden' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });
  }
}

test('reconciliation submits the reviewed sequence and a superseded failure stays out of current alerts', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 870 }, colorScheme: 'dark' });
  t.after(() => page.close());
  const { responses } = await fixture(page);
  const old = { ...externalRun, id: 'old', executionId: 'n8n:10', status: 'failed', superseded: true };
  const current = { ...externalRun, caseId: 'ticket', id: 'current', sequence: 3, executionId: 'n8n:11', status: 'running',
    lastConfirmedAt: new Date(Date.now() - 90_000).toISOString() };
  Object.assign(responses, externalCase(), { '/cases/ticket/external-runs': [old, current] });
  await page.route('**/api/cases/ticket/external-runs/current/confirm-stopped', async route => {
    assert.equal(route.request().postDataJSON().sequence, 3);
    await route.fulfill({ status: 409, json: { error: 'The attempt changed.' } });
  });
  await page.goto(url + '/#/cases/ticket');
  const currentReports = page.getByRole('region', { name: 'External activity' });
  await currentReports.getByText('Contact lost').waitFor();
  assert.equal(await currentReports.getByRole('alert').count(), 0);
  await page.getByRole('button', { name: 'Inspect runs' }).press('Enter');
  await page.getByText('Superseded', { exact: true }).waitFor();
  await page.getByText('Reconcile a stopped workflow').press('Enter');
  await page.getByLabel(/What did you check/).fill('Stopped the source and confirmed no receipt.');
  await page.getByText('Confirm stopped without a write').press('Enter');
  await page.getByText('The attempt changed.').waitFor();
});

for (const width of [390, 1280]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`worker registration keeps the token out of every helper at ${width} in ${colorScheme} mode`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 870 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      responses['/setup'] = { connectors: [], areas: [] };
      responses['/config'] = { system: { publicUrl: 'https://trimtab.example.org' } };
      responses['/workflows'] = [];
      const agents = [{ id: 'existing', status: 'active', hasToken: true }, { id: 'paused', status: 'paused', hasToken: true }];
      const token = 'one-time-placeholder';
      await page.route('**/api/agents', async route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: agents });
        const agent = { id: 'trainer', status: 'active', hasToken: true };
        assert.deepEqual(route.request().postDataJSON(), { id: agent.id, description: 'External ticket worker' });
        agents.push(agent);
        return route.fulfill({ json: { agent, token } });
      });
      await page.goto(url + '/#/settings/workflows');
      const trigger = page.getByRole('button', { name: 'Connect a worker' });
      await trigger.press('Enter');
      const setup = page.getByRole('region', { name: 'Connect a worker' });
      assert.equal(await setup.getByRole('option', { name: /paused/ }).count(), 0);
      await setup.getByText('Register a new worker').click();
      await setup.getByLabel('New worker ID').fill('existing');
      assert.equal(await setup.getByRole('button', { name: 'Register worker' }).isDisabled(), true);
      await setup.getByLabel('New worker ID').fill('trainer');
      await setup.getByRole('button', { name: 'Register worker' }).press('Enter');
      await setup.getByText(token).waitFor();
      await setup.getByRole('button', { name: 'Done' }).press('Enter');
      await setup.getByText('Trimtab · test/trainer', { exact: true }).waitFor();
      assert.equal(await page.getByText(token).count(), 0);
      await setup.getByText('Put a write under policy').press('Enter');
      for (const name of ['Download credential check', 'Claim ticket step', 'Report activity', 'Propose action', 'Read outcome']) {
        const downloading = page.waitForEvent('download');
        await setup.getByRole('button', { name }).click();
        const download = await downloading;
        const content = readFileSync(await download.path(), 'utf8');
        assert.doesNotMatch(content, /one-time-placeholder|credentials"|Bearer /);
        const flow = JSON.parse(content);
        assert.equal(flow.active, false);
        assert.ok(flow.nodes.some((node: { type: string }) => node.type.endsWith(name === 'Download credential check'
          ? '.manualTrigger' : '.executeWorkflowTrigger')));
        for (const node of flow.nodes) {
          if (!node.type.endsWith('.httpRequest')) continue;
          assert.match(node.parameters.url, /^=?https:\/\/trimtab\.example\.org\/api\//);
          assert.deepEqual(node.parameters.headerParameters.parameters, [{ name: 'X-Trimtab-Worker', value: 'test/trainer' }]);
          assert.equal(node.parameters.options.redirect.redirect.followRedirects, false);
        }
      }
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await setup.getByRole('tab', { name: 'Direct worker' }).press('Enter');
      await setup.getByText('GET https://trimtab.example.org/api/external-runs/capabilities').waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await setup.getByText('Close guide').click();
      assert.equal(await trigger.evaluate(element => element === document.activeElement), true);
      await trigger.click();
      assert.equal(await page.getByText(token).count(), 0);
      assert.deepEqual(writes, []);
    });

    test(`discovery checks the selected step before activation at ${width} in ${colorScheme} mode`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page);
      const { workflow, draft, overview } = discoveryExample();
      responses['/setup'] = { connectors: [], areas: [] };
      responses['/config'] = { system: { publicUrl: 'https://trimtab.example.org' } };
      responses['/agents'] = [{ id: draft.reporterId, status: 'active', hasToken: true }];
      responses['/workflows'] = [];
      responses['/workflow-steps'] = overview;
      let scans = 0;
      await page.route('**/api/workflow-steps/discover', async route => {
        scans++;
        if (scans === 1) return route.fulfill({ status: 409, json: { error: 'Check the discovery key.' } });
        if (scans === 2) return route.fulfill({ json: [] });
        return route.fulfill({ json: [scans === 4 ? { ...workflow, revision: 'changed' } : workflow] });
      });
      await page.route('**/api/workflow-steps', async route => {
        if (route.request().method() === 'GET') return route.fulfill({ json: overview });
        assert.deepEqual(route.request().postDataJSON(), { workflowId: workflow.id, nodeId: 'send', revision: workflow.revision,
          step: 'notify', reporterId: 'ticket-reviewer', mode: 'govern', actionType: 'ticket.comment' });
        overview.links.unshift(draft);
        return route.fulfill({ json: draft });
      });
      await page.route('**/api/workflow-steps/*/activate', async route => {
        assert.deepEqual(route.request().postDataJSON(), { version: 2 });
        Object.assign(draft, { status: 'active', version: 3 });
        return route.fulfill({ json: draft });
      });
      await page.route('**/api/workflow-steps/*/disconnect', async route => {
        assert.deepEqual(route.request().postDataJSON(), { version: 3 });
        overview.links.shift();
        return route.fulfill({ json: { ...draft, status: 'disconnected' } });
      });
      await page.goto(url + '/#/settings/workflows');
      const panel = page.getByRole('region', { name: 'Existing n8n steps' });
      const discover = panel.getByRole('button', { name: 'Discover workflows' });
      await panel.getByText('Observed', { exact: true }).waitFor();
      await panel.getByText('Controllable', { exact: true }).waitFor();
      assert.equal(scans, 0);
      await discover.press('Enter');
      await panel.getByText(/Check the discovery key/).waitFor();
      await discover.click();
      await panel.getByText(/No workflows visible/).waitFor();
      await panel.getByText('Close discovery').click();
      await discover.click();
      await panel.getByRole('combobox', { name: 'Workflow', exact: true }).selectOption(workflow.id);
      await panel.getByRole('combobox', { name: 'Workflow step', exact: true }).selectOption('send');
      await panel.getByLabel('Reporting worker').selectOption(draft.reporterId);
      await panel.getByLabel('Ticket step key').fill('notify');
      await panel.getByLabel('What should Trimtab do?').selectOption('govern');
      await panel.getByLabel('Action under policy').selectOption('ticket.comment');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await panel.getByText('Save draft').press('Enter');
      await panel.getByText('Draft', { exact: true }).waitFor();
      assert.equal(await panel.locator('summary:focus').count(), 1);
      const activate = panel.getByRole('button', { name: 'Activate step' });
      assert.equal(await activate.isDisabled(), true);
      for (const [label, suffix] of [['Download step check', 'probe'], ['Download step helper', 'start']] as const) {
        const downloading = page.waitForEvent('download');
        await panel.getByRole('button', { name: label }).click();
        const content = readFileSync(await (await downloading).path(), 'utf8');
        assert.ok(content.includes('https://trimtab.example.org/api/workflow-steps/' + draft.id + '/' + suffix));
        assert.ok(content.includes('test/ticket-reviewer'));
        assert.doesNotMatch(content, /credentials"|Bearer |DISCOVERY_API_KEY/);
      }
      Object.assign(draft, { status: 'tested', version: 2, testedAt: now.toISOString() });
      await panel.getByText('Test passed', { exact: true }).waitFor({ timeout: 8500 });
      await activate.press('Enter');
      await panel.getByText(/Waiting for the first report/).waitFor();
      assert.equal(await panel.getByText('Policy-enforced', { exact: true }).count(), 0);
      Object.assign(draft, { coverage: 'policy-enforced', lastReport: now.toISOString(), caseId: 'ticket' });
      await panel.getByText('Policy-enforced', { exact: true }).waitFor({ timeout: 8500 });
      assert.equal(await panel.getByRole('link', { name: 'Open latest case' }).getAttribute('href'), '#/cases/ticket');
      await discover.click();
      const selected = panel.locator('details').filter({ hasText: /Post result/ });
      await selected.getByText(/latest scan differs/).waitFor();
      await panel.getByText('Close discovery').click();
      await selected.getByText(/latest scan differs/).waitFor();
      assert.equal(await panel.getByText('Policy-enforced', { exact: true }).count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await panel.getByRole('button', { name: 'Disconnect step' }).press('Enter');
      await panel.getByRole('button', { name: 'Confirm disconnect' }).press('Enter');
      await selected.waitFor({ state: 'hidden' });
      assert.equal(await discover.evaluate(element => element === document.activeElement), true);
    });

    test(`workflow setup previews only selected fields and checks delivery at ${width} in ${colorScheme} mode`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 860 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page);
      responses['/setup'] = { connectors: [], areas: [] };
      responses['/config'] = { system: { publicUrl: 'https://trimtab.example.org' } };
      responses['/agents'] = [{ id: 'invoices', status: 'active', hasToken: true }];
      let records: Record<string, unknown>[] = [];
      const pending = Promise.withResolvers<void>();
      let forbidden = false;
      await page.route('**/api/workflows', async route => {
        await pending.promise;
        if (forbidden) return route.fulfill({ status: 403, json: { error: 'Access changed' } });
        if (route.request().method() === 'GET') return route.fulfill({ json: records });
        const body = route.request().postDataJSON();
        assert.doesNotMatch(JSON.stringify(body), /private-data|INV-42|December supplies/);
        assert.equal(body.write.threshold, 200);
        assert.deepEqual(body.fields, ['region']);
        records = [{ ...body, id: 'flow', status: 'awaiting_executor', openRuns: 1, pendingActions: 1, coverage: ['start'] }];
        return route.fulfill({ json: records[0] });
      });
      await page.goto(url + '/#/settings/workflows');
      await page.getByText('Loading workflow connections…').waitFor();
      pending.resolve();
      await page.getByText(/No workflows connected/).waitFor();
      const trigger = page.getByRole('button', { name: 'New connection' });
      await trigger.press('Enter');
      await page.getByLabel('Reporting agent').selectOption('invoices');
      await page.getByLabel('Sample columns and one row').fill('bad');
      await page.getByText(/Use unique headers/).waitFor();
      await page.getByLabel('Sample columns and one row').fill(
        'number\tlabel\tlink\tregion\ttotal\trevision\tother\nINV-42\tDecember supplies\thttps://example.org/i\tWest\t125\t1\tprivate-data');
      await page.getByLabel('Business reference').selectOption('number');
      await page.getByLabel('Case title').selectOption('label');
      await page.getByLabel('Source link').selectOption('link');
      await page.getByRole('checkbox', { name: 'region' }).check();
      await page.getByRole('checkbox', { name: /Require approval/ }).press('Space');
      await page.getByLabel('Require approval above').fill('200');
      const preview = await page.getByRole('region', { name: 'Storage preview' }).innerText();
      assert.match(preview, /December supplies/);
      assert.match(preview, /Subject to policy/);
      assert.doesNotMatch(preview, /private-data/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await page.getByRole('button', { name: 'Save connection' }).press('Enter');
      await page.getByText(/Partial coverage/).waitFor();
      assert.equal(await trigger.evaluate(element => element === document.activeElement), true);
      const downloaded = page.waitForEvent('download');
      await page.getByText('Download delivery check').click();
      assert.equal((await downloaded).suggestedFilename(), 'trimtab-check.json');
      await page.getByText('Disconnect safely').press('Enter');
      assert.equal(await page.getByRole('button', { name: 'Disconnect', exact: true }).isDisabled(), true);
      await page.route('**/workflows/flow/enable', route => route.fulfill({ status: 409, json: { error: 'Check the executor URL' } }));
      await page.getByText('Test return path and enable').press('Enter');
      await page.getByText('Check the executor URL').waitFor();
      forbidden = true;
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.getByText('Access changed').waitFor();
      assert.equal(await page.getByText('Download delivery check').count(), 0);
    });
  }
}

test('reconnecting during a pending workflow request rechecks access once after it settles', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 860 }, colorScheme: 'light' });
  t.after(() => page.close());
  const { responses } = await fixture(page);
  responses['/setup'] = { connectors: [], areas: [] };
  responses['/config'] = { system: { publicUrl: 'https://trimtab.example.org' } };
  responses['/agents'] = [];
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let requests = 0;
  await page.route('**/api/workflows', async route => {
    if (++requests === 1) {
      started.resolve();
      await release.promise;
      return route.fulfill({ json: [] });
    }
    return route.fulfill({ status: 403, json: { error: 'Access changed' } });
  });
  await page.goto(url + '/#/settings/workflows');
  await started.promise;
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('trimtab-reconnected'));
  });
  assert.equal(requests, 1);
  release.resolve();
  await page.getByText('Access changed').waitFor({ timeout: 2500 });
  assert.equal(requests, 2);
  assert.equal(await page.getByText(/No workflows connected/).count(), 0);
});

test('a read-only workstation can find the shared address but cannot configure a workflow', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'auditor');
  responses['/setup'] = { connectors: [], areas: [] };
  await page.goto(url + '/#/settings/workflows');
  await page.getByText('Open Trimtab on another workstation').press('Enter');
  await page.getByText(/This address works only/).waitFor();
  assert.equal(await page.locator('details').filter({ hasText: 'Open Trimtab on another workstation' }).getByRole('link').count(), 0);
  await page.getByText(/Pair Trimtab.exe/).waitFor();
  assert.equal(await page.getByRole('button', { name: 'New connection' }).count(), 0);
  assert.deepEqual(writes, []);
});

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`workstation instructions offer a configured HTTPS link and never share loopback at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page);
      responses['/setup'] = { connectors: [], areas: [] };
      responses['/config'] = {
        connectors: [], roles: [], runtimes: { providers: [] }, system: { publicUrl: 'https://trimtab.company.example' },
        pipeline: { rules: [] }, github: { enabled: false, repos: [] }, mail: { smtp: {}, imap: {} },
        n8n: { enabled: false, types: [] },
      };
      responses['/cases'] = [];
      await page.goto(url + '/#/settings/overview');
      const panel = page.locator('details').filter({ hasText: 'Open Trimtab on another workstation' });
      await panel.getByText('Open Trimtab on another workstation').press('Enter');
      const link = panel.getByRole('link', { name: 'https://trimtab.company.example' });
      await link.waitFor();
      assert.equal(await link.getAttribute('href'), 'https://trimtab.company.example');
      assert.doesNotMatch(await panel.innerText(), /127\.0\.0\.1|localhost/);
      assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth));
    });

    test(`the right external attempt owns its proposal, evidence and PR at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page, 'auditor');
      Object.assign(responses, externalCase(), publishedAttempt());
      await page.goto(url + '/#/cases/ticket');
      await page.getByRole('button', { name: 'Inspect runs' }).press('Enter');
      const original = page.locator('.external-report').filter({ hasText: 'Attempt 1' });
      const retry = page.locator('.external-report').filter({ hasText: 'Attempt 2' });
      await original.getByText('Date filter tests passed').waitFor();
      await original.locator('summary').filter({ hasText: 'code.publish' }).press('Enter');
      await original.getByText('Publish the date filter.').waitFor();
      assert.match(await original.innerText(), /codex · \$0/);
      assert.equal(await original.getByRole('link', { name: 'example/fitness#17' }).getAttribute('href'),
        'https://github.com/example/fitness/pull/17');
      assert.equal(await original.getByRole('link', { name: 'Implementation plan' }).getAttribute('href'), 'https://example.org/plan');
      assert.doesNotMatch(await retry.innerText(), /tests passed|code.publish|#17|Implementation plan/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(writes, []);
    });

    test(`an external implementer replaces an interrupted planner on the open case at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      await page.clock.setFixedTime(now);
      const { responses, writes } = await fixture(page, 'auditor');
      Object.assign(responses, externalCase(), { '/cases/ticket/external-runs': [] });
      await page.goto(url + '/#/cases/ticket');
      await page.getByText(/planner stopped \(interrupted\)/).waitFor();
      responses['/cases/ticket/external-runs'] = [{ ...externalRun,
        executionUrl: 'https://workflows.example.org/workflow/demo/executions/842',
        details: { runtime: 'codex', model: 'test-1', durationMs: 12500, summary: 'Updating the filter' },
      }];
      const activity = page.getByRole('region', { name: 'External activity' });
      await activity.getByText(/implementer/).waitFor({ timeout: 10000 });
      assert.match(await activity.innerText(), /Editing/);
      assert.match(await activity.innerText(), /Last confirmed 12 seconds ago/);
      assert.match(await activity.innerText(), /Reported by ticket-worker/);
      assert.match(await activity.innerText(), /External.*Trigger unknown/s);
      assert.doesNotMatch(await activity.innerText(), /Scheduled|Started by ticket-worker/);
      assert.equal(await page.getByText(/planner stopped/).count(), 0);
      assert.equal(await page.getByText('Planning', { exact: true }).count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.reload();
      await activity.getByText(/implementer/).waitFor();
      await page.getByRole('button', { name: 'Inspect runs' }).press('Enter');
      await page.getByText('Updating the filter').waitFor();
      await page.getByText(/codex · test-1 · 12.5 s · Cost unknown/).waitFor();
      assert.equal(await page.getByRole('link', { name: 'n8n:842', exact: true }).getAttribute('href'),
        'https://workflows.example.org/workflow/demo/executions/842');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      await page.getByText(/planner · interrupted/).waitFor();
      await activity.getByText(/implementer/).waitFor();
      assert.equal(await page.getByRole('button', { name: /Cancel|Start run/ }).count(), 0);
      assert.deepEqual(writes, []);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [1280, 390]) {
    test(`one policy task at a time at ${width}px in ${colorScheme} mode`, async t => {
      const page = await browser.newPage({ colorScheme, viewport: { width, height: 850 } });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      await page.goto(url + '/#/policy');
      await page.getByText(/Shadow Mode is active/).waitFor();
      await page.getByText(/Missing capabilities/).waitFor();
      assert.equal(await page.locator('tbody tr').count(), 0);
      assert.equal(await page.locator('.policy-editor').count(), 0);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      const rules = page.getByRole('link', { name: 'Approval rules' });
      await rules.focus();
      await page.keyboard.press('Enter');
      await page.getByRole('heading', { name: 'Rules', exact: true }).waitFor();
      assert.equal(await page.locator('tbody tr').count(), 101);
      await page.goBack();
      await rules.waitFor();
      await page.getByRole('link', { name: 'Check a permission' }).click();
      await page.getByRole('combobox', { name: 'Agent' }).selectOption('implementer');
      await page.getByRole('combobox', { name: 'Action' }).selectOption('git.push');
      await page.getByLabel('repo', { exact: true }).fill('sample/export');
      const branch = page.getByLabel('branch', { exact: true });
      await branch.fill('agent/export');
      await branch.press('Enter');
      await page.getByText('Normally runs automatically').waitFor();
      await page.getByText('Incomplete check').waitFor();
      await page.getByText('Simulated effect').waitFor();
      await branch.fill('main');
      assert.equal(await page.getByText('Normally runs automatically').count(), 0);
      await branch.press('Enter');
      await page.getByText('Denied by policy').waitFor();
      await page.goto(url + '/#/policy?edit=capabilities&agent=implementer');
      await page.locator('.policy-agent-row.active').filter({ hasText: 'implementer' }).waitFor();
      assert.equal(await page.locator('tbody tr').count(), 0);
      await page.getByRole('button', { name: 'Cancel', exact: true }).last().click();
      await rules.waitFor();
      await page.getByRole('link', { name: 'Version history' }).click();
      await page.getByRole('link', { name: 'Restore this version' }).click();
      await page.getByRole('button', { name: /Propose rollback/ }).waitFor();
      await page.getByRole('button', { name: 'Cancel', exact: true }).click();
      await page.getByRole('link', { name: 'Restore this version' }).waitFor();
      assert.deepEqual(writes, []);
      await page.goto(url + '/#/policy?edit=rules&agent=clarifier');
      await page.getByLabel('Which action?').fill('mail.send');
      await page.getByText(/already requires approval/).waitFor();
      assert.equal(await page.getByRole('button', { name: 'Require approval', exact: true }).count(), 0);
      const allowed = source.replace('  - match: mail.send\n', '  - match: mail.send\n    decision: allow\n');
      const active = parsePolicy(allowed);
      responses['/policy'] = active;
      responses['/policy/versions/2'] = { ...versions[0], source: allowed, version: active.version };
      await page.reload();
      await page.getByLabel('Which action?').fill('mail.send');
      await page.getByRole('button', { name: 'Require approval', exact: true }).click();
      await page.getByText(/already requires approval/).waitFor();
      assert.equal(await page.locator('.policy-rule-card').count(), 1);
      const task = page.getByRole('combobox', { name: 'Edit one setting' });
      await task.selectOption('spend');
      assert.equal(await page.getByText('Action rate limits', { exact: true }).filter({ visible: true }).count(), 0);
      await page.getByLabel('Max USD').last().fill('17');
      await task.selectOption('breakers');
      await page.getByText(/Proposal 3 with the same target/).waitFor();
      await task.selectOption('guardrails');
      await page.getByRole('combobox', { name: 'Personal information' }).selectOption('deny');
      await task.selectOption('yaml');
      const candidate = parsePolicy(await page.locator('#policy-source').inputValue());
      assert.equal(evaluate(candidate, { agentId: 'clarifier', type: 'mail.send' }).decision, 'queue');
      assert.equal(evaluate(candidate, { agentId: 'intake', type: 'mail.send' }).decision, 'allow');
      assert.equal(candidate.costBudgets.find(b => b.per === 'day')?.usd, 17);
      assert.equal(candidate.guardrails?.pii, 'deny');
      assert.deepEqual(candidate.breakers, active.breakers);
      assert.deepEqual(candidate.budgets, active.budgets);
      assert.deepEqual(candidate.trustRamp, active.trustRamp);
      assert.deepEqual(writes, []);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`incident resolution keeps work paused and administrative controls explain scope at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      const admin = { id: 'alice', role: 'admin', displayName: 'Alice', status: 'active', notifyByEmail: false };
      const at = '2026-12-10T12:00:00Z';
      Object.assign(responses, {
        '/auth/session': { user: admin, tenant: { name: 'Test project', id: 'test' } },
        '/users': [admin, { ...admin, id: 'bob', displayName: 'Bob', role: 'approver' }],
        '/setup': { connectors: [], areas: [] },
        '/config': { system: { tenantId: 'test', startedAt: at, restartable: true }, variables: [] },
        '/incidents/repeat': { id: 'repeat', number: 7, title: 'Repeated mail', status: 'contained', createdAt: at, containedAt: at,
          trigger: { kind: 'breaker', rule: 'repeat' }, agentId: 'clarifier', switch: { kind: 'agent', agentId: 'clarifier' },
          openedBy: { type: 'system', id: 'policy' }, links: [{ type: 'case', id: 'export', caseId: 'export', label: 'Review export' }], notes: [] },
        '/agents/clarifier': { id: 'clarifier', status: 'paused', pausedReason: 'Repeated mail' },
      });
      await page.goto(url + '/#/incidents/repeat');
      const release = page.getByRole('checkbox', { name: /when resolving/ });
      await release.waitFor();
      assert.equal(await release.isChecked(), false);
      await page.getByText('Affected work').waitFor();
      await page.goto(url + '/#/account');
      const email = 'alice@example.com';
      responses['/auth/contact'] = { ...admin, email, notifyByEmail: true };
      await page.getByLabel('Email address').fill(email);
      await page.getByRole('checkbox', { name: /Send a mail/ }).press('Space');
      const save = page.waitForRequest(request => request.url().endsWith('/auth/contact'));
      await page.getByRole('button', { name: 'Save', exact: true }).press('Enter');
      assert.deepEqual((await save).postDataJSON(), { email, notifyByEmail: true });
      await page.getByText('Saved.', { exact: true }).waitFor();
      await page.goto(url + '/#/users');
      const disable = page.getByRole('button', { name: 'Disable', exact: true }).last();
      const dialog = page.getByRole('dialog');
      await disable.press('Enter');
      await dialog.getByText(/Test project/).waitFor();
      assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)));
      await disable.evaluate(node => (node as HTMLButtonElement).focus());
      assert.ok(await dialog.evaluate(node => node.contains(document.activeElement)));
      await dialog.getByRole('button', { name: 'Close', exact: true }).press('Tab');
      // A scrollable message can be its own tab stop on narrow screens.
      if (await dialog.locator('.modal-body:focus').count()) await page.keyboard.press('Tab');
      assert.ok(await dialog.getByRole('button', { name: 'Cancel' }).evaluate(node => node === document.activeElement));
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await disable.evaluate(node => node === document.activeElement));
      await page.route('**/api/users/bob', route => route.fulfill({ status: 403, json: { error: 'Permission denied.' } }));
      await disable.press('Enter');
      await dialog.getByRole('button', { name: 'Disable account' }).press('Enter');
      await page.getByText('Permission denied.', { exact: true }).first().waitFor();
      assert.equal(await page.locator('input[type=password]').count(), 0);
      await page.goto(url + '/#/settings/system');
      const restart = page.getByRole('button', { name: 'Restart server' });
      await restart.press('Enter');
      await page.getByRole('dialog').getByText(/every tenant/i).waitFor();
      await page.keyboard.press('Escape');
      await dialog.waitFor({ state: 'hidden' });
      assert.ok(await restart.evaluate(node => node === document.activeElement));
      assert.deepEqual(writes, ['/auth/contact']);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`connector holds and a plan-review preview at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      const rule = { name: 'review-plan', stage: 'Review', on: 'action.queued', when: { type: 'plan.propose' }, run: 'reviewer', task: 'Review the plan' };
      Object.assign(responses, {
        '/execution/holds': ['mail.send'], '/setup': { connectors: [], areas: [] },
        '/config': { connectors: [], roles: [{ id: 'reviewer' }], github: { repos: [] }, pipeline: { id: 'test', active: true, enabled: true, rules: [rule] } },
        '/pipeline/catalog': { 'action.queued': { type: 'string', agent: 'string', tier: 'string' }, 'plan.reviewed': { verdict: 'string' } },
        '/pipeline/preview': [{ rule: 'review-plan', agent: 'reviewer', context: [{ name: 'Guidelines', version: 3, sha256: 'aaaaaaaa' }] }],
        '/outbox': [{ actionId: 'old', type: 'ticket.create', summary: 'Example ticket', caseId: 'export', recordedAt: '2026-12-10T12:00:00Z' }],
      });
      await page.goto(url + '/#/settings/pipeline');
      await page.getByText('Required integrations unavailable').waitFor();
      await page.getByText('Preview an event').press('Enter');
      await page.getByRole('button', { name: 'Preview matches' }).click();
      await page.getByText(/Guidelines v3/).waitFor();
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      const drawer = page.getByRole('dialog');
      assert.equal(await drawer.getByLabel('Condition field').inputValue(), 'type');
      assert.equal(await drawer.getByLabel('Condition value').inputValue(), 'plan.propose');
      await drawer.getByRole('combobox', { name: /When event occurs/ }).selectOption('plan.reviewed');
      assert.equal(await drawer.getByLabel('Condition field').count(), 0);
      await page.keyboard.press('Escape');
      await page.getByRole('button', { name: 'Edit', exact: true }).click();
      await drawer.getByRole('button', { name: 'Add condition' }).click();
      await drawer.getByLabel('Condition field').last().selectOption('agent');
      await drawer.getByLabel('Condition value').last().fill('true');
      responses['/config/pipeline'] = responses['/config'];
      const submitted = page.waitForRequest(request => request.url().endsWith('/config/pipeline'));
      await drawer.getByRole('button', { name: 'Save rule' }).press('Enter');
      const body = (await submitted).postDataJSON();
      assert.deepEqual(body.rules[0].when, { type: 'plan.propose', agent: 'true' });
      await page.goto(url + '/#/outbox');
      await page.locator('.outbox-entry').getByText('Simulated').waitFor();
      assert.deepEqual(writes, ['/pipeline/preview', '/config/pipeline']);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`automatic Codex pricing in bulk and individual assignments at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      const agentId = 'implementer';
      const model = 'gpt-6.3-astra';
      const pricing = { inputUsdPerMTok: 8, cachedInputUsdPerMTok: 0.4, outputUsdPerMTok: 40 };
      const assigned = { runtime: 'codex', model, pricing: null, assignedAt: '2026-12-10T12:00:00Z', assignedBy: { type: 'human', id: 'admin' } };
      responses['/runner'] = {
        roles: [{ id: agentId }], runtimes: [{ id: 'codex', available: true, name: 'Codex CLI' }],
        worksWith: [{ agentId, role: true, runtime: 'codex', model, pricing, assigned }],
      };
      responses['/runner/models'] = {};
      responses['/agents/implementer'] = { id: agentId, status: 'active', createdAt: assigned.assignedAt };
      responses['/agents/implementer/track-record'] = [];
      responses['/agents/assignment'] = { updated: [agentId], runtime: 'codex', model, pricing };
      responses['/agents/implementer/assignment'] = { ...assigned, pricing, assigned };
      await page.goto(url + '/#/agents');
      await page.getByRole('button', { name: 'Set model for all' }).click();
      const dialog = page.getByRole('dialog');
      const select = dialog.getByRole('combobox', { name: /Model/ });
      await select.selectOption(model);
      const estimate = /\$8\.00 input.*\$0\.40 cached input.*\$40\.00 output/;
      await dialog.getByText(estimate).waitFor();
      const custom = page.getByRole('checkbox', { name: 'Use custom prices' });
      await custom.check();
      await dialog.getByLabel('USD per million input tokens').fill('1');
      const apply = dialog.getByRole('button', { name: /Apply to 1 agent/ });
      await apply.click();
      await dialog.getByText(/Enter both prices/).waitFor();
      assert.deepEqual(writes, []);
      await select.selectOption('gpt-6.2-sol');
      assert.equal(await custom.isChecked(), false);
      await select.selectOption(model);
      const bulkRequest = page.waitForRequest('**/api/agents/assignment');
      await apply.click();
      assert.equal((await bulkRequest).postDataJSON().pricing, null);
      await dialog.waitFor({ state: 'hidden' });

      await page.goto(url + '/#/agents/implementer');
      await page.getByRole('tab', { name: 'Runtime & Model' }).click();
      await page.getByText(estimate).waitFor();
      assert.equal(await custom.isChecked(), false, 'effective rates are never saved as manual overrides');
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
      await custom.check();
      await page.getByLabel('USD per million input tokens').fill('2');
      await page.getByLabel('USD per million output tokens').fill('5');
      const request = page.waitForRequest('**/api/agents/implementer/assignment');
      await page.getByRole('button', { name: 'Save', exact: true }).click();
      const override = { inputUsdPerMTok: 2, outputUsdPerMTok: 5 };
      assert.deepEqual((await request).postDataJSON().pricing, override);

      // An existing manual rate for the runtime default must survive reopening the form.
      const saved = { ...assigned, model: null, pricing: override };
      responses['/runner'] = {
        roles: [{ id: agentId }], runtimes: [{ id: 'codex', available: true, name: 'Codex CLI' }],
        worksWith: [{ agentId, role: true, ...saved, assigned: saved }],
      };
      await page.reload();
      await page.getByRole('tab', { name: 'Runtime & Model' }).click();
      assert.equal(await page.getByLabel('USD per million input tokens').inputValue(), '2');
      assert.equal(await page.getByLabel('USD per million output tokens').inputValue(), '5');
    });

    test(`agent filters never hide the scope of bulk changes at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      responses['/agents'] = ['implementer', 'external-client', 'trimtab'].map(id => ({
        id, status: 'active', description: 'Test agent', createdAt: '2026-12-10T12:00:00Z',
      }));
      responses['/runner'] = { roles: [{ id: 'implementer' }], worksWith: [], runtimes: [{ id: 'claude-code', available: true, name: 'Claude Code' }] };
      await page.goto(url + '/#/agents');
      await page.getByRole('tab', { name: /Managed roles/ }).click();
      await page.getByRole('button', { name: 'Set model for all' }).click();
      const dialog = page.getByRole('dialog');
      await dialog.getByText('implementer', { exact: true }).waitFor();
      await dialog.getByRole('combobox', { name: /Apply to/ }).selectOption('all');
      await dialog.getByText('external-client, implementer').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('tab', { name: /External/ }).click();
      await page.getByRole('link', { name: 'external-client' }).waitFor();
      await page.getByRole('button', { name: 'Add agent' }).click();
      await dialog.getByText(/Review external action permissions/).waitFor();
      await dialog.getByRole('tab', { name: /External/ }).click();
      await dialog.getByRole('button', { name: 'Register agent' }).waitFor();
      await page.keyboard.press('Escape');
      assert.deepEqual(writes, []);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`staging recovery shows the healthy image, approval and incident at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page, 'approver');
      const restoredArtifact = 'sha256:' + 'c'.repeat(64);
      const recovery = { ...deploymentFailure[2], stage: 'rolled_back', restoredArtifact, incidentId: 'incident',
        approvedBy: 'operator', actionId: 'rollback-action', health: 'healthy' };
      Object.assign(responses, externalCase(), {
        '/cases/ticket/external-runs': [], '/cases/ticket/delivery': {
          merged: { repo: 'example/fitness', number: 7 }, separate: true, events: [...deploymentFailure, recovery],
        },
      });
      await page.goto(url + '/#/cases/ticket');
      const panel = page.getByRole('region', { name: 'Release progress' });
      await panel.getByText('Restored on staging · Healthy').waitFor();
      assert.ok((await panel.innerText()).includes(restoredArtifact));
      assert.match(await panel.innerText(), /merged code unchanged. Delivery remains blocked/);
      assert.equal(await panel.getByRole('link', { name: 'Recovery incident' }).getAttribute('href'), '#/incidents/incident');
      await panel.getByText('staging · Deployment rolled back').press('Enter');
      await panel.getByText('Docker health check · healthy').waitFor();
      assert.match(await panel.innerText(), /Approved by operator · Action rollback-action/);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });

    test(`gateway accounts use console decisions and admins can revoke an old link at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page);
      const admin = { id: 'alice', role: 'admin', displayName: 'Alice', status: 'active', notifyByEmail: false };
      const user = { ...admin, role: 'approver', id: 'bob', displayName: 'Bob', teamsUserId: 'teams-bob' };
      responses['/auth/session'] = { user: admin, tenant: { name: 'Test project', id: 'test' }, gateway: true };
      responses['/users'] = [admin, user];
      await page.goto(url + '/#/account');
      await page.getByText(/managed by your identity provider/).waitFor();
      await page.getByLabel('Email address').waitFor();
      assert.equal(await page.getByRole('checkbox', { name: /Send a mail/ }).count(), 0);
      assert.equal(await page.locator('input[type=password]').count(), 0);
      await page.goto(url + '/#/users');
      const row = page.getByRole('row').filter({ hasText: 'Bob' });
      await row.getByText('Teams linked').waitFor();
      assert.equal(await row.getByText('Reset password').count(), 0);
      await row.getByRole('button', { name: 'Disable', exact: true }).press('Enter');
      await page.getByRole('dialog').getByText(/revokes chat links/).waitFor();
      await page.keyboard.press('Escape');
      await row.getByRole('button', { name: 'Contact' }).press('Enter');
      const dialog = page.getByRole('dialog');
      await dialog.getByText('teams-bob').waitFor();
      assert.equal(await dialog.getByRole('button', { name: /Link Microsoft/ }).count(), 0);
      await dialog.getByRole('button', { name: 'Remove link' }).press('Enter');
      await page.route('**/api/users/bob/chat-links/teams', route => {
        assert.equal(route.request().method(), 'DELETE');
        responses['/users'] = [admin, { ...user, teamsUserId: null }];
        return route.fulfill({ json: { ok: true } });
      });
      await dialog.getByRole('button', { name: 'Confirm removal' }).press('Enter');
      await dialog.waitFor({ state: 'hidden' });
      await row.getByText('Teams linked').waitFor({ state: 'hidden' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });

    test(`chat ownership requires a signed reply and a separate confirmation at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page, 'approver');
      const path = '/auth/chat-links';
      const slack = { channel: 'slack', enabled: true, linkedId: null };
      const code = 'ttl_' + 'a'.repeat(43);
      const challenge = { id: 'one', expiresAt: new Date(Date.now() + 300000).toISOString() };
      responses[path] = [slack];
      await page.route('**/api/auth/chat-links/slack/start', route => {
        responses[path] = [{ ...slack, pending: { ...challenge, externalUserId: null } }];
        return route.fulfill({ status: 201, json: { ...challenge, code } });
      });
      await page.route('**/api/auth/chat-links/slack/confirm', route => {
        assert.deepEqual(route.request().postDataJSON(), { id: challenge.id });
        responses[path] = [{ ...slack, linkedId: 'U_TEST' }];
        return route.fulfill({ json: { ok: true } });
      });
      await page.route('**/api/auth/chat-links/slack', route => {
        assert.equal(route.request().method(), 'DELETE');
        responses[path] = [slack];
        return route.fulfill({ json: { ok: true } });
      });
      await page.goto(url + '/#/account');
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      await button('Link Slack').press('Enter');
      await page.getByText('/trimtab-link ' + code).waitFor();
      assert.equal(await button('Confirm Slack account').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      responses[path] = [{ ...slack, pending: { ...challenge, externalUserId: 'U_TEST' } }];
      await button('Check for reply').press('Enter');
      await button('Confirm Slack account').waitFor();
      assert.equal(await page.getByText(code).count(), 0);
      await button('Confirm Slack account').press('Enter');
      await button('Remove link').press('Enter');
      await button('Confirm removal').press('Enter');
      await button('Link Slack').waitFor();
      responses[path] = [{ ...slack, enabled: false }];
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.getByText(/Chat linking is off/).waitFor();
      assert.equal(await button('Link Slack').count(), 0);
    });

    test(`an isolated review starts on the selected PR revision at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page, 'approver');
      const repo = 'acme/app';
      const headSha = 'b'.repeat(40);
      Object.assign(responses, externalCase(), {
        '/runner': { enabled: true, isolated: true, roles: [{ id: 'reviewer', description: 'Review', workspace: true,
          assignment: { runtime: 'codex' } }], repos: [repo], runtimes: [{ id: 'codex', available: true, access: 'gateway' }] },
        '/cases/ticket/pull-requests': [41, 42].map(number => ({ number, repo, state: 'open', base: 'main',
          head: 'agent/pr-' + number, id: 'pr-' + number, headSha: number === 41 ? 'a'.repeat(40) : headSha,
          createdAt: now.toISOString(), updatedAt: now.toISOString(), reviewStatus: 'pending_review',
          url: 'https://github.com/acme/app/pull/' + number, events: [] })),
      });
      await page.goto(url + '/#/cases/ticket');
      await page.getByRole('button', { name: 'Inspect runs' }).press('Enter');
      const select = page.getByRole('combobox', { name: 'Pull request revision' });
      await select.waitFor();
      const start = page.getByRole('button', { name: 'Start run', exact: true });
      assert.ok(await start.isDisabled());
      await select.selectOption({ label: '#42 · bbbbbbbb' });
      await page.getByPlaceholder('What should the agent do on this case?').fill('Review the selected change');
      await page.route('**/api/cases/ticket/runs', route => route.request().method() === 'GET' ? route.fallback()
        : route.fulfill({ status: 400, json: { error: 'The PR changed. Request a fresh run.' } }));
      const submitted = page.waitForRequest(req => req.method() === 'POST' && req.url().endsWith('/cases/ticket/runs'));
      await start.click();
      assert.deepEqual((await submitted).postDataJSON(), { agentId: 'reviewer', task: 'Review the selected change', repo, pr: 42, headSha });
      await page.getByText('The PR changed. Request a fresh run.').waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    });

    test(`administrators can review data sharing before connecting at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 900 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      responses['/setup'] = { connectors: [], areas: [] };
      responses['/config'] = {
        system: { secretsEnabled: true },
        mail: { smtp: { host: 'smtp.example.test', simulateAgents: true }, imap: { host: 'imap.example.test', opensCases: true } },
        github: { repos: ['team/alpha'], apiUrl: 'https://api.github.com', gitUrl: 'https://github.com', issueLabels: [] },
        n8n: { baseUrl: 'https://automation.test', timeoutSeconds: 30, types: [{
          type: 'ticket.change', webhook: '/webhook/private-route', target: { properties: { ticketId: {} } },
          payload: { properties: { newStatus: {} } },
        }] },
        runtimes: { isolated: true, enabled: ['codex'], limits: { concurrency: 1, timeoutMinutes: 5, maxBudgetUsd: null },
          providers: [{ name: 'Test runtime', id: 'codex', enabled: true, available: true, access: 'gateway', command: 'codex' }] },
      };
      const drawer = page.getByRole('dialog');
      const preview = drawer.getByRole('region', { name: 'Data sharing preview' });
      const open = async (label: string) => {
        await page.getByRole('article').filter({ hasText: label }).getByRole('button', { name: 'Configure' }).click();
        await preview.waitFor();
      };
      const close = async () => {
        assert.ok(await preview.evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth));
        await page.keyboard.press('Escape');
        await drawer.waitFor({ state: 'hidden' });
      };
      await page.goto(url + '/#/settings/integrations');
      await open('n8n Workflows');
      await drawer.getByPlaceholder('http://localhost:5678').fill('https://user:test-pass@automate.example.test/private-route?token=hidden-value');
      await preview.getByRole('button', { name: 'Fields sent by action type' }).click();
      const details = await preview.innerText();
      assert.match(details, /https:\/\/automate.example.test/);
      assert.match(details, /ticketId.*newStatus/s);
      assert.doesNotMatch(details, /test-pass|private-route|hidden-value/);
      await drawer.getByRole('tab', { name: 'YAML' }).click();
      await drawer.getByLabel('n8n YAML').fill('types: []');
      assert.match(await preview.innerText(), /Edited YAML/);
      assert.doesNotMatch(await preview.innerText(), /ticketId/);
      await close();
      await open('GitHub');
      await drawer.getByRole('button', { name: 'Advanced & GitHub Enterprise' }).click();
      await drawer.getByPlaceholder('https://api.github.com').fill('https://git.example.test/api/v3');
      assert.match(await preview.innerText(), /git.example.test/);
      assert.match(await preview.innerText(), /committed code/);
      await close();
      await open('Email (SMTP & IMAP)');
      await drawer.getByPlaceholder('smtp.example.com').fill('relay.example.test');
      assert.match(await preview.innerText(), /relay.example.test.*simulated.*imap.example.test.*imports/s);
      await close();
      await page.goto(url + '/#/settings/runtimes');
      await page.getByText(/Test runtime and its model provider/).waitFor();
      await page.getByText('Isolated model proxy', { exact: true }).waitFor();
      assert.equal(await page.locator('input[type=password]').count(), 0);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      assert.deepEqual(writes, []);
    });

    test(`practice and project setup are separate at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      responses['/setup'] = { connectors: [], areas: [] };
      responses['/config'] = {
        connectors: [], roles: [], runtimes: { providers: [] }, system: {}, pipeline: { rules: [] },
        github: { enabled: true, repos: [] }, mail: { smtp: {}, imap: {} }, n8n: { enabled: false, types: [] },
      };
      responses['/cases'] = [];
      await page.goto(url + '/#/settings/overview');
      await page.getByRole('button', { name: 'Simulate approval' }).press('Enter');
      await page.getByText(/Nothing was sent/).waitFor();
      await page.getByRole('button', { name: 'Set up a project' }).click();
      await page.getByText('Connect a test repository').waitFor();
      await page.reload();
      await page.getByText('Project checklist').waitFor();
      await page.getByText('Offline isolated runner cannot reach MCP').waitFor();
      await page.goto(url + '/#/settings/integrations');
      await page.getByText('Configured', { exact: true }).waitFor();
      await page.getByText(/GitHub receives/).waitFor();
      await page.goto(url + '/#/settings/overview');
      responses['/auth/session'] = { user: { role: 'auditor' }, tenant: { id: 'test', name: 'Test' } };
      await page.reload();
      await page.getByRole('heading', { name: 'Connected systems', exact: true }).waitFor();
      assert.equal(await page.getByText('Set up a project').count(), 0);
      assert.deepEqual(writes, []);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`inspect the exact merge revision and request changes at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      const headSha = 'a'.repeat(40);
      const pull = {
        repo: 'acme/app', number: 42, id: 'one', state: 'open', head: 'agent/revised', base: 'main', headSha,
        reviewedHeadSha: 'b'.repeat(40), reviewStatus: 'pending_review', events: [], url: 'https://github.com/acme/app/pull/42',
        createdAt: now, reviewGate: { blocked: true, reason: 'Waiting for fresh review' },
      };
      const requests: string[] = [];
      page.on('request', request => {
        if (request.url().includes('/inspect?')) requests.push(request.url());
        if (request.url().endsWith('/one/review')) assert.equal(request.postDataJSON().headSha, headSha);
      });
      const merge = { ...decision('merge', 'pr.merge'), caseId: 'ticket',
        target: { repo: pull.repo, pr: 42, base: 'main', headSha }, waitingForReview: true,
        decisionHold: { kind: 'review', reason: 'Waiting for fresh review' } };
      Object.assign(responses, externalCase(), {
        '/actions': [merge], '/cases/ticket/actions': [merge], '/cases/ticket/pull-requests': [pull],
        '/cases/ticket/delivery': { separate: true, events: [] },
        '/pull-requests/one/inspect': {
          pullRequest: pull, live: true, headSha, files: [{ filename: 'export.ts', status: 'modified', additions: 1, deletions: 1 }],
          checks: [{ id: '1', name: 'lint', conclusion: 'success' }, { id: '2', name: 'unit', conclusion: 'failure' }],
          checksOverall: 'failing', planScope: { revision: 3, outside: ['export.ts'] }, protection: { blocker: 'A passing trusted check is required.' },
        },
        '/pull-requests/one/review': { kind: 'comment' },
      });
      await page.goto(url + '/#/inbox');
      await page.getByText('Nothing waits for you.').waitFor();
      assert.equal(await page.locator('#queue-merge').count(), 0);
      await page.goto(url + '/#/cases/ticket');
      await page.locator('.case-signals').getByText('Awaiting review').first().waitFor();
      await page.getByLabel('Release progress').getByText('Awaiting automated review').waitFor();
      assert.equal(await page.getByRole('button', { name: 'Review decisions' }).count(), 0);
      await page.getByText('The commit changed.', { exact: false }).waitFor();
      assert.equal(await page.locator('.pr-inspector .callout').count(), 1);
      await page.getByText(/A passing trusted check is required/).waitFor();
      await page.getByText(/1 path outside scope/).waitFor();
      assert.equal(await page.locator('.pr-check-name').first().innerText(), 'unit');
      assert.equal(await page.getByRole('button', { name: /Authorize merge/ }).count(), 0);
      assert.ok(requests.every(request => request.endsWith('patches=false')));
      await Promise.all([
        page.waitForResponse(response => response.url().includes('patches=true')),
        page.getByRole('button', { name: 'Inspect diff' }).click(),
      ]);
      await page.getByText('Leave pull request feedback').click();
      const form = page.locator('.pr-review-form');
      assert.equal(await form.getByRole('button').count(), 1);
      assert.ok(await form.locator('option[value="approve"]').isDisabled());
      await form.getByRole('combobox', { name: 'Review outcome' }).selectOption('changes_requested');
      assert.deepEqual(writes, []);
      assert.ok(await form.getByRole('button', { name: 'Request changes' }).isDisabled());
      await page.locator('.pr-review-form textarea').fill('Please fix the test.');
      await page.locator('.pr-review-form button[type=submit]').click();
      await page.getByText(/GitHub accepted a comment only/).waitFor();
      assert.deepEqual(writes, ['/pull-requests/one/review']);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`return a workflow merge for revision at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      const headSha = 'a'.repeat(40);
      const pull = { repo: 'acme/app', number: 42, id: 'one', state: 'open', head: 'agent/revised', base: 'main', headSha,
        reviewedHeadSha: headSha, reviewStatus: 'approved', url: 'https://github.com/acme/app/pull/42',
        createdAt: now, events: [{ id: 'earlier', kind: 'comment', author: 'alice', body: 'Comment only · Fix dates', occurredAt: now }] };
      const merge = { ...decision('merge', 'github.pr.merge'), caseId: 'ticket',
        target: { repo: pull.repo, pr: 42, branch: pull.head }, payload: { commit: headSha } };
      Object.assign(responses, externalCase(), {
        '/auth/session': { user: { id: 'alice', role: 'admin' }, tenant: { id: 'test', name: 'Test' } },
        '/actions': [merge], '/cases/ticket/actions': [merge], '/cases/ticket/pull-requests': [pull],
        '/cases/ticket/delivery': { separate: true, events: [] },
        '/pull-requests/one/inspect': { pullRequest: pull, live: true, headSha, files: [], checks: [], checksOverall: 'none' },
      });
      await page.route('**/api/pull-requests/one/review', async route => {
        assert.deepEqual(route.request().postDataJSON(), { verdict: 'changes_requested', body: 'Fix dates', headSha });
        const revised = { ...pull, changesRequested: true, reviewGate: { blocked: true, reason: 'Changes requested.' } };
        responses['/cases/ticket/pull-requests'] = [revised];
        responses['/pull-requests/one/inspect'] = { pullRequest: revised, live: true, headSha, files: [], checks: [], checksOverall: 'none' };
        responses['/cases/ticket/actions'] = [{ ...merge, status: 'rejected' }];
        responses['/actions'] = [];
        await route.fulfill({ json: { kind: 'review', routedToWorkflow: true } });
      });
      await page.goto(url + '/#/inbox');
      await page.locator('#queue-merge').press('Enter');
      await page.getByRole('button', { name: 'Authorize merge' }).waitFor();
      assert.equal(await page.getByRole('button', { name: /Edit first/ }).count(), 0);
      if (width === 390) {
        await page.getByText('Leave pull request feedback').click();
        await page.getByRole('button', { name: 'Use earlier feedback' }).click();
        const form = page.locator('.pr-review-form');
        assert.equal(await form.locator('textarea').inputValue(), 'Fix dates');
        await form.getByRole('button', { name: 'Request changes' }).click();
      } else {
        const request = page.getByRole('button', { name: 'Request changes' });
        assert.ok(await request.isDisabled());
        await page.getByLabel('Decision note or requested changes').fill('Fix dates');
        assert.ok(await page.getByRole('button', { name: /^Reject/ }).isDisabled());
        await request.click();
      }
      await page.getByText('Nothing waits for you.').waitFor();
      await page.goto(url + '/#/cases/ticket');
      await page.locator('.case-signals').getByText('Changes requested').first().waitFor();
      await page.getByText('Waiting for a revised commit.').first().waitFor();
      await page.getByLabel('Release progress').getByText('Changes requested · Awaiting revision').waitFor();
      assert.equal(await page.getByRole('button', { name: /Review decisions|Authorize merge/ }).count(), 0);
      await page.keyboard.press('a');
      assert.deepEqual(writes, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      const sample = externalCase();
      responses['/cases'] = [{ ...sample['/cases/ticket'], latestRun: null, delivery: sample['/cases/ticket/delivery'],
        failedCount: 0, queuedCount: 0, changesRequested: true, actionCount: 1, lastActivityAt: now,
        stage: 'Merge', externalRuns: [], pipelinePaused: false }];
      await page.goto(url + '/#/cases');
      await page.locator('.case-signals').getByText('Changes requested').first().waitFor();
      assert.equal(await page.getByText('Open next decision').count(), 0);
    });
  }
}

test('auditors can inspect the active source but cannot edit or restore from direct links', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const { writes } = await fixture(page, 'auditor');
  await page.goto(url + '/#/policy/source');
  await page.locator('pre.policy-source').waitFor();
  assert.equal(await page.locator('pre.policy-source').textContent(), source);
  for (const route of ['/restore/1', '?edit=yaml']) {
    await page.goto(url + '/#/policy' + route);
    await page.getByText(/Only admins can change/).waitFor();
    assert.equal(await page.locator('form').count(), 0);
  }
  assert.deepEqual(writes, []);
});

test('missing history, stale versions and unavailable policy data are explicit', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const { responses } = await fixture(page);
  responses['/policy/versions'] = [];
  await page.goto(url + '/#/policy/history');
  await page.getByText('No policy versions yet.').waitFor();
  responses['/policy/versions'] = versions.slice(1);
  await page.goto(url + '/#/policy/restore/1');
  await page.getByText(/policy changed/).waitFor();
  delete responses['/policy'];
  await page.goto(url + '/#/policy');
  await page.getByText('Missing fixture /policy').waitFor();
});

test('Back can keep unsaved YAML and an incident proposal must compare a concurrent version', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const { responses, writes } = await fixture(page);
  responses['/policy/catalog'] = { managedRoleIds: [], actionTypes: [], activeAdminCount: 1, directActivationAllowed: true };
  await page.goto(url + '/#/policy');
  await page.getByText('Read the active policy').waitFor();
  await page.getByText('Read the active policy').click();
  await page.evaluate(() => { window.location.hash = '#/policy?edit=yaml&incident=test-incident'; });
  const yaml = page.locator('#policy-source');
  await yaml.fill('invalid: [');
  await page.getByText('Invalid policy:', { exact: true }).waitFor();
  const draft = source + '\n# Test change\n';
  await yaml.click();
  await yaml.fill(draft);
  await page.getByText(/Validated candidate/).waitFor();
  await page.getByRole('button', { name: 'Simulate impact' }).click();
  await page.getByText(/1 incomplete/).click();
  await page.getByText(/Missing changed paths/).waitFor();
  await yaml.fill(draft + '# Another change\n');
  assert.equal(await page.getByText(/1 incomplete/).count(), 0);
  await yaml.fill(draft);
  const warning = page.waitForEvent('dialog').then(async dialog => {
    assert.match(dialog.message(), /Discard/);
    await dialog.dismiss();
  });
  await Promise.all([page.goBack(), warning]);
  await page.waitForFunction(() => window.location.hash.includes('incident=test-incident'));
  assert.equal(await yaml.inputValue(), draft);
  assert.equal(await page.getByRole('button', { name: /Activate directly/ }).count(), 0);
  await page.locator('#policy-summary').fill('Review repeated proposals');
  const requests: number[] = [];
  await page.route('**/api/incidents/test-incident/policy-changes', async route => {
    requests.push(route.request().postDataJSON().replaces);
    return route.fulfill({ status: 409, json: { error: 'Concurrent edit' } });
  });
  const third = { ...versions[0], seq: 3, version: 'test@3' };
  responses['/policy/versions'] = [third, ...versions];
  responses['/policy/versions/3'] = { ...third, source: source + '\n# Concurrent edit\n' };
  const propose = page.getByRole('button', { name: /Propose change/ });
  await propose.click();
  const accept = page.getByRole('button', { name: /Use version 3/ });
  await accept.waitFor();
  assert.ok(await propose.isDisabled());
  await accept.click();
  await propose.click();
  await page.getByText('Concurrent edit', { exact: true }).waitFor();
  assert.deepEqual(requests, [2, 3]);
  assert.deepEqual(writes, []);
});

for (const role of ['admin', 'approver', 'auditor']) {
  for (const width of [390, 1280]) {
    test(`Home and case navigation keep ${role} controls at ${width}px`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme: width === 390 ? 'dark' : 'light' });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page, role);
      const item = {
        id: 'export', number: 12, title: 'Review export', status: 'open', externalRef: 'TEST-42', pipelinePaused: true,
        queuedCount: 0, actionCount: 0, stage: 'Planning', createdAt: '2026-12-10T12:00:00Z', lastActivityAt: '2026-12-10T12:00:00Z',
      };
      Object.assign(responses, {
        '/cases': [item], '/cases/export': item,
        '/runner': { enabled: false }, '/pipeline': { enabled: false }, '/cases/export/pipeline': { stage: 'Planning', paused: {}, triggers: [] },
        '/audit': { entries: [] }, '/incidents': [{ id: 'test' }],
        '/cockpit': { openIncidentsCount: 1, pausedAgents: [], activeRuns: [], recentRuns: [], spendTodayUsd: 0, dailyBudgetUsd: null,
          metrics: { firstPassApprovalRate: null, avgCycleTimeMinutes: null, avgCostPerMergedPrUsd: null } },
      });
      for (const path of ['actions', 'runs', 'messages', 'rollback', 'pull-requests', 'artifacts', 'verifications']) {
        responses['/cases/export/' + path] = [];
      }
      await page.goto(url + '/#/home');
      await page.getByText('Needs attention').waitFor();
      await page.locator('.topbar').getByText('Test project').waitFor();
      if (width === 390) await page.getByRole('button', { name: 'Open navigation' }).click();
      const nav = page.getByRole('navigation', { name: 'Primary' });
      assert.equal(await nav.getByText('Users').count(), role === 'admin' ? 1 : 0);
      await nav.getByText('Cases', { exact: true }).click();
      const search = page.getByRole('searchbox');
      await search.fill('TEST-42');
      await page.getByRole('tab', { name: /Paused/ }).click();
      await page.getByRole('link', { name: /Review export/ }).click();
      await page.getByText(/Pipeline paused · An operator/).waitFor();
      const halt = page.getByRole('button', { name: 'Halt everything' });
      assert.equal(await halt.count(), role === 'admin' ? 1 : 0);
      if (role === 'admin') {
        await halt.click();
        await page.getByRole('dialog', { name: 'Halt everything' }).waitFor();
        await page.keyboard.press('Escape');
      }
      await page.goBack();
      await search.waitFor();
      assert.equal(await search.inputValue(), 'TEST-42');
      assert.equal(await page.getByRole('tab', { name: /Paused/ }).getAttribute('aria-selected'), 'true');
      assert.deepEqual(writes, []);
    });
  }
}

test('only an unconfirmed running worker passes the contact deadline and elapsed time stops at the last report', () => {
  const at = Date.parse(externalRun.lastConfirmedAt);
  const running = { ...externalRun, status: 'running' } as const;
  assert.equal(contactLost(running, at + 59_999), false);
  assert.equal(contactLost(running, at + 60_000), true);
  for (const status of ['waiting', 'succeeded', 'cancelled', 'failed', 'skipped'] as const) {
    assert.equal(contactLost({ ...running, status }, at + 86_400_000), false);
  }
  assert.equal(elapsed(running.startedAt, running.lastConfirmedAt, at + 86_400_000), '15 min');
  assert.equal(elapsed(running.lastConfirmedAt, undefined, at - 1), '0 s');
  assert.equal(elapsed(running.lastConfirmedAt, undefined, at + 3_720_000), '1 h 2 min');
});

test('only current work moves and a worker name alone cannot establish the editing step', () => {
  const run = { ...externalRun, reportedAgent: 'implementer', stage: null, status: 'running',
    lastConfirmedAt: new Date().toISOString() } as const;
  assert.equal(runningStep(run, false)?.label, 'Running');
  assert.equal(runningStep({ ...run, stage: 'Publishing' }, false)?.icon, 'arrow');
  assert.equal(runningStep({ ...run, stage: 'Triage' }, false)?.icon, 'scan');
  assert.equal(runningStep({ ...run, lastConfirmedAt: 'invalid' }, false), null);
  assert.equal(runningStep({ ...run, superseded: true }, false), null);
  assert.equal(runningStep({ ...run, status: 'waiting' }, false), null);
  assert.equal(runningStep(run, true), null);
});

test('case summaries identify the next step for active, waiting and stopped work', () => {
  const item: Activity = { status: 'open', queuedCount: 0, failedCount: 0, pipelinePaused: false, latestRun: null,
    stage: 'Planning', externalRuns: [], delivery: { separate: false, events: [] } };
  const planner = { id: 'planner-run', agentId: 'planner', createdAt: externalRun.startedAt,
    runtime: 'codex', model: null,
    startedBy: { type: 'human', id: 'sam' }, trigger: null,
    stage: 'Planning', startedAt: externalRun.startedAt, finishedAt: null, status: 'running' } as const;
  const paused = caseProgress({ ...item, queuedCount: 1, pipelinePaused: true, latestRun: planner,
    externalRuns: [{ ...externalRun, status: 'waiting' }] });
  assert.equal(paused.decision, '1 pending decision');
  assert.equal(paused.managed?.agentId, 'planner');
  assert.equal(paused.external[0]?.reportedAgent, 'implementer');
  assert.match(paused.hints.join(' '), /operator/);
  const waiting = caseProgress({ ...item, externalRuns: [{ ...externalRun, status: 'waiting' }] });
  assert.match(waiting.hints.join(' '), /at the source/);
  const finished = caseProgress({ ...item, externalRuns: [{ ...externalRun, status: 'succeeded' }] });
  assert.match(finished.hints.join(' '), /Review the result/);
  assert.match(caseProgress({ ...item, failedCount: 1 }).hints.join(' '), /failed/);
  assert.match(caseProgress({ ...item, status: 'closed' }).hints.join(' '), /Closed/);
  const failed = { ...planner, status: 'failed', finishedAt: externalRun.startedAt } as const;
  assert.match(caseProgress({ ...item, latestRun: failed }).hints.join(' '), /Inspect the run/);
  assert.match(caseProgress({ ...item, latestRun: { ...failed, status: 'succeeded' } }).hints.join(' '), /Review the result/);
  const merged = caseProgress({ ...item, latestRun: failed, delivery: { separate: true, events: [],
    merged: { repo: 'example/fitness', number: 7 } }, externalRuns: [{ ...externalRun, status: 'skipped' }] });
  assert.equal(merged.awaitingDelivery, true);
  assert.equal(merged.attention, false);
  assert.deepEqual(merged.hints, []);
});

test('an approver can inspect an unconfirmed provider outcome but cannot settle it', async t => {
  const page = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'dark' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'approver');
  Object.assign(responses, externalCase(), { '/cases/ticket/actions': [{
    ...decision('failed'), caseId: 'ticket', status: 'failed',
    execution: { attemptId: 'failed:1', reconciliation: 'required', error: 'Connection closed' },
  }] });
  await page.goto(url + '/#/cases/ticket');
  await page.getByRole('tab', { name: /Actions & Undo/ }).click();
  await page.getByText('Provider outcome unconfirmed').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Record outcome' }).count(), 0);
  assert.deepEqual(writes, []);
});

function decision(id: string, type = 'mail.send') {
  return {
    id, revision: 1, caseId: 'export', status: 'queued', riskTier: 'T2', type, agentId: 'planner',
    requestedBy: null, target: { to: id + '@example.com' }, payload: { subject: id, body: 'Test message' },
    reason: 'Consider ' + id, createdAt: '2026-12-10T12:00:00Z', waitingForReview: false,
  };
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`project access shows only assigned work and waits for a different approver at ${width} in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page, 'approver');
      const repository = 'team/alpha';
      const user = { id: 'alice', displayName: 'Alice', role: 'approver', projects: { tenantWide: false, repositories: {
        [repository]: 'approver', 'team/beta': 'auditor',
      } } };
      const item = { ...decision('project', 'pr.open'), repository, firstApprovalBy: null,
        target: { repo: repository, head: 'feature', base: 'main' }, payload: { title: 'Review changes' } };
      const readOnly = { ...item, id: 'readonly', caseId: 'other', repository: 'team/beta', target: { ...item.target, repo: 'team/beta' } };
      responses['/auth/session'] = { user, tenant: { id: 'test', name: 'Team' } };
      const current = { id: 'export', number: 12, title: 'Export settings', status: 'open', repository, createdAt: item.createdAt };
      responses['/cases'] = [current, { ...current, id: 'other', repository: 'team/beta', title: 'Read only' }];
      responses['/cases/export'] = current;
      responses['/actions'] = [readOnly, item];
      responses['/audit'] = { entries: [] };
      responses['/cases/export/pipeline'] = { paused: null, triggers: [] };
      for (const id of ['other', 'export']) {
        for (const path of ['actions', 'messages', 'runs', 'rollback', 'pull-requests', 'artifacts', 'verifications']) {
          responses['/cases/' + id + '/' + path] = [];
        }
      }
      responses['/runner'] = { enabled: true, repos: ['team/beta', repository], roles: [
        { id: 'builder', repository: 'team/beta', workspace: true }, { id: 'writer', repository, workspace: true },
      ] };
      let votes = 0;
      await page.route('**/api/actions/project/approve', route => {
        votes++;
        const voted = { ...item, firstApprovalBy: user.id };
        responses['/actions'] = [readOnly, voted];
        responses['/cases/export/actions'] = [voted];
        return route.fulfill({ json: voted });
      });
      await page.goto(url + '/#/');
      if (width === 390) await page.locator('#queue-project').click();
      const card = page.locator('.action-card');
      await card.getByText(/Two people must approve/).waitFor();
      const approve = card.getByRole('button', { name: /^Approve/ });
      await approve.click();
      await page.getByText('Nothing waits for you.').waitFor();
      await page.keyboard.press('a');
      assert.equal(votes, 1);
      assert.equal(await page.locator('#queue-project').count(), 0);
      assert.equal(await page.locator('#queue-readonly').count(), 0);
      assert.equal(await page.locator('a[href="#/reports"], a[href="#/settings"]').count(), 0);
      await page.goto(url + '/#/cases/export');
      await page.getByRole('heading', { name: 'Waiting for another approver' }).waitFor();
      await card.getByText(/alice approved this revision/).waitFor();
      assert.equal(await approve.isDisabled(), true);
      await page.getByRole('tab', { name: /Actions & Undo/ }).click();
      const rolePicker = page.getByRole('combobox', { name: 'Optional agent role to start' });
      await rolePicker.waitFor();
      assert.deepEqual(await rolePicker.locator('option').evaluateAll(options => options.map(o => o.getAttribute('value'))), ['', 'writer']);
      responses['/cases'] = [];
      await page.goto(url + '/#/cases?new');
      const picker = page.getByRole('combobox', { name: /Repository/ });
      await picker.waitFor();
      assert.deepEqual(await picker.locator('option').allTextContents(), [repository]);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
      assert.deepEqual(writes, []);
    });
  }
}

test('opening Inbox defers both editor bundles until requested', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const { responses } = await fixture(page);
  responses['/cases'] = [];
  responses['/actions'] = [decision('first')];
  await page.goto(url + '/#/inbox');
  await page.locator('.action-card').getByText('first@example.com', { exact: true }).waitFor();
  const editors = readdirSync('apps/console/dist/assets').filter(name => /^(Policy|Settings)View-.*\.js$/.test(name));
  assert.equal(editors.length, 2);
  const transfers = () => page.evaluate(() => performance.getEntriesByType('resource')
    .filter(entry => entry.name.endsWith('.js'))
    .map(entry => ({ name: entry.name, size: (entry as PerformanceResourceTiming).transferSize })));
  const inbox = await transfers();
  assert.ok(inbox.length > 0);
  assert.ok(inbox.every(asset => !editors.some(editor => asset.name.endsWith(editor))));
  // Reproduce loading both editors eagerly with the same build and HTTP encoding.
  for (const editor of editors) await page.addScriptTag({ type: 'module', url: url + '/assets/' + editor });
  const eager = await transfers();
  const inboxBytes = inbox.reduce((sum, asset) => sum + asset.size, 0);
  const eagerBytes = eager.reduce((sum, asset) => sum + asset.size, 0);
  assert.ok(eagerBytes > inboxBytes && inboxBytes > 0);
  t.diagnostic(JSON.stringify({ inboxBytes, eagerBytes }));
});

test('queue refresh never redirects keyboard approval to a different action or revision', async t => {
  const page = await browser.newPage();
  t.after(() => page.close());
  const { responses, writes } = await fixture(page);
  const first = decision('first');
  responses['/cases'] = [];
  responses['/actions'] = [first];
  await page.goto(url + '/#/inbox');
  const detail = page.locator('.action-card');
  await detail.getByText('first@example.com', { exact: true }).waitFor();
  responses['/actions'] = [decision('incoming'), first];
  await page.getByText('Consider incoming', { exact: true }).first().waitFor({ timeout: 8000 });
  assert.match(await detail.innerText(), /first@example.com/);
  responses['/actions'] = [decision('incoming'), { ...first, revision: 2 }];
  await page.getByText(/Select an action to review/).waitFor({ timeout: 8000 });
  await page.keyboard.press('a');
  assert.equal(await detail.count(), 0);
  assert.deepEqual(writes, []);
});

for (const width of [390, 1280]) {
  for (const colorScheme of ['light', 'dark'] as const) {
    test(`reviewing decisions at ${width}px in ${colorScheme} mode keeps restrictions visible`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const auditor = colorScheme === 'dark';
      const { responses, writes } = await fixture(page, auditor ? 'auditor' : 'admin');
      responses['/auth/session'] = { user: { id: 'alice', role: auditor ? 'auditor' : 'admin' }, tenant: { id: 'test', name: 'Test' } };
      responses['/cases'] = [];
      responses['/actions'] = [
        { ...decision('plan', 'plan.propose'), waitingForReview: true, payload: { summary: 'Export rows', plan: 'Plan text' } },
        decision('first'),
        { ...decision('change', 'policy.change'), requestedBy: { type: 'human', id: 'alice' }, riskTier: 'T3', payload: { replaces: 1, source } },
        decision('custom', 'demo.record'),
      ];
      responses['/actions/plan/review-gate'] = { blocked: true, reason: 'Automated review required' };
      await page.goto(url + '/#/inbox');
      await page.getByText(auditor ? 'Read-only' : 'Ready for decision', { exact: true }).first().waitFor();
      assert.equal(await page.locator('#queue-plan').count(), 0);
      if (!auditor) assert.equal(await page.locator('#queue-change').count(), 0);
      const card = page.locator('.action-card');
      for (const id of auditor ? ['first', 'change', 'custom'] : ['first', 'custom']) {
        const row = page.locator('#queue-' + id);
        await row.press('Enter');
        await page.locator('#decision-detail:focus').waitFor();
        await card.getByText('Revision 1').waitFor();
        if (auditor) await card.getByText(/As an auditor/).waitFor();
        if (id === 'change') {
          await card.getByText(/Compared with version 1/).waitFor();
        }
        if (id === 'custom' || id === 'first') await card.getByText(id + '@example.com').first().waitFor();
        const approve = card.getByRole('button', { name: /^Approve/ });
        if (auditor) assert.equal(await approve.count(), 0);
        else assert.equal(await approve.isDisabled(), false);
        if (width === 390) {
          assert.equal(await row.isVisible(), false);
          await page.getByRole('button', { name: 'Back to decisions' }).click();
          // The list becomes visible one frame before focus returns to the previous decision.
          await page.locator('#queue-' + id + ':focus').waitFor();
        }
      }
      assert.deepEqual(writes, []);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`a pinned workflow write cannot be edited at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      responses['/actions'] = [decision('write', 'workflow.write')];
      await page.goto(url + '/#/inbox');
      await page.locator('#queue-write').press('Enter');
      await page.locator('#decision-detail:focus').waitFor();
      await page.getByRole('button', { name: /^Approve/ }).waitFor();
      assert.equal(await page.getByRole('button', { name: /Edit first/ }).count(), 0);
      await page.keyboard.press('e');
      assert.equal(await page.locator('.decision').count(), 1);
      assert.deepEqual(writes, []);
    });

    test(`a missing guided receipt leads to the stopped workflow check at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      Object.assign(responses, externalCase(), {
        '/cases/ticket/external-runs': [{ ...externalRun, status: 'failed', claim: { step: 'workflow.invoice' }, actionIds: ['failed'] }],
        '/cases/ticket/actions': [{ ...decision('failed', 'workflow.write'), caseId: 'ticket', status: 'failed',
          execution: { attemptId: 'failed:1', reconciliation: 'required', error: 'Missing receipt' } }],
      });
      await page.goto(url + '/#/cases/ticket');
      await page.getByRole('tab', { name: /Actions & Undo/ }).click();
      await page.getByText('Provider outcome unconfirmed').waitFor();
      assert.equal(await page.getByRole('button', { name: 'Record outcome' }).count(), 0);
      await page.getByRole('button', { name: 'Check stopped workflow' }).click();
      await page.getByText('Reconcile a stopped workflow').waitFor();
      assert.deepEqual(writes, []);
    });

    test(`record a provider outcome without repeating an action at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      const attemptId = '7009346c-20da-42f3-9041-d93abb81c183:1';
      const execution = { attemptId, connectorId: 'smtp', error: 'Connection closed', reconciliation: 'required', startedAt: now };
      const action = { ...decision('failed'), caseId: 'ticket', status: 'failed', execution };
      const path = '/actions/failed/reconcile';
      const outcome = width === 390 ? 'observed' : 'absent';
      const note = 'Checked the message log';
      const updated = { ...action, execution: { ...execution, reconciliation: outcome } };
      Object.assign(responses, externalCase(), { '/cases/ticket/actions': [action], [path]: updated });
      await page.goto(url + '/#/cases/ticket');
      await page.getByRole('tab', { name: /Actions & Undo/ }).click();
      await page.getByText('Provider outcome unconfirmed').waitFor();
      await page.getByText(attemptId).waitFor();
      const record = page.getByRole('button', { name: 'Record outcome' });
      assert.equal(await record.isDisabled(), true);
      await page.getByLabel('Provider outcome').selectOption(outcome);
      assert.equal(await record.isDisabled(), true);
      await page.getByLabel('Evidence note').fill(note);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      const submitted = page.waitForRequest(request => request.url().endsWith(path));
      responses['/cases/ticket/actions'] = [updated];
      await record.click();
      assert.deepEqual((await submitted).postDataJSON(), { attemptId, outcome, note });
      await page.getByText(outcome === 'observed' ? 'Effect observed' : 'Effect absent').waitFor();
      assert.equal(await record.count(), 0);
      assert.deepEqual(writes, [path]);
    });

    test(`inspect a stopped run and preview recovery without writes at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page);
      const at = '2026-12-10T12:00:00Z';
      const actor = { type: 'human', id: 'alice' };
      const run = { id: 'current', status: 'failed', agentId: 'planner', startedBy: actor, createdAt: at, startedAt: at,
        finishedAt: at, error: 'Test failure', task: 'Review export', costUsd: null, turns: null, inputTokens: null };
      Object.assign(responses, {
        '/cases/export': { id: 'export', number: 12, title: 'Review export', status: 'open', createdAt: at },
        '/runner': { enabled: false }, '/pipeline': { enabled: true }, '/cases/export/pipeline': { stage: 'Planning', paused: null,
          triggers: [{ id: 'pending', rule: 'plan', event: 'case.opened', status: 'pending', agentId: 'planner', createdAt: at }] },
        '/audit': { entries: [
          { seq: 4, occurredAt: at, actor, eventType: 'action.failed', subject: { type: 'action', id: 'failed' }, payload: { errorSha256: 'a'.repeat(64) }, hash: '4123456789' },
          { seq: 3, occurredAt: at, actor, eventType: 'action.executed', subject: { type: 'action', id: 'sent' }, payload: { resultSha256: 'b'.repeat(64) }, hash: '3123456789' },
          { seq: 2, occurredAt: at, actor, eventType: 'action.executed', subject: { type: 'action', id: 'old' }, payload: { result: { summary: 'Earlier delivery' } }, hash: '2123456789' },
          { seq: 1, occurredAt: at, actor, eventType: 'case.opened', subject: { type: 'case', id: 'export' }, payload: { title: 'Review export' }, hash: '0123456789' },
        ] },
        '/cases/export/runs': [run, { ...run, id: 'earlier', status: 'succeeded', result: 'Plan ready', error: null }],
        '/cases/export/rollback': [
          { action: { ...decision('sent'), status: 'executed' }, undo: { state: 'possible', how: 'Send retraction', restores: false, accepts: ['body'] } },
          { action: { ...decision('merged', 'pr.merge'), status: 'executed' }, undo: { state: 'not possible', accepts: [] } },
        ],
      });
      for (const path of ['messages', 'pull-requests', 'artifacts']) responses['/cases/export/' + path] = [];
      responses['/cases/export/actions'] = [
        { ...decision('sent'), status: 'executed', execution: { result: { summary: 'Recorded delivery' }, finishedAt: at } },
        { ...decision('failed'), status: 'failed', execution: { error: 'Test mail failure', finishedAt: at } },
      ];
      const evidence = { caseId: 'export', id: 'check', recordedBy: actor, createdAt: at, status: 'passed', kind: 'checks',
        summary: 'Synthetic tests', checks: [], screenshots: [{ label: 'Preview image' }], touchedPaths: [] };
      responses['/cases/export/verifications'] = [evidence];
      await page.goto(url + '/#/cases/export');
      await page.getByText('Awaiting implementation').waitFor();
      const load = page.getByText('Load logs and screenshots');
      await load.waitFor();
      assert.equal(await page.getByAltText('Preview image').count(), 0);
      responses['/cases/export/verifications'] = [{ ...evidence, screenshots: [{ label: 'Preview image',
        dataUrl: 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==' }] }];
      await load.press('Enter');
      await page.getByAltText('Preview image').waitFor();
      await page.getByRole('button', { name: 'Inspect runs' }).click();
      await page.getByText(/Test failure/).waitFor();
      await page.getByText(/Last useful result/).waitFor();
      await page.getByText(/Start run opens a new session for the selected role/).waitFor();
      await page.getByRole('tab', { name: /Actions & Undo/ }).click();
      await page.getByText(/original mail stays delivered/).waitFor();
      await page.getByText(/Manual follow-up/).first().waitFor();
      await page.getByRole('tab', { name: /Timeline/ }).click();
      await page.getByText(/executed mail.send: Recorded delivery/).waitFor();
      await page.getByText(/could not execute mail.send: Test mail failure/).waitFor();
      await page.getByText(/executed an action: Earlier delivery/).waitFor();
      await page.getByText('Event details').first().click();
      await page.getByRole('tab', { name: /Actions & Undo/ }).click();
      await page.getByText('Restart or delete').click();
      await page.getByRole('button', { name: 'Restart case' }).click();
      await page.getByText(/Skip 1 pending trigger/).waitFor();
      await page.keyboard.press('Escape');
      assert.deepEqual(writes, []);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`report evidence and manual verification at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page, 'auditor');
      responses['/audit'] = { entries: [{ seq: 1, actor: { type: 'system', id: 'cli' }, eventType: 'report.generated',
        payload: { sha256: 'reportDigest' }, subject: { type: 'report', id: 'sample' }, occurredAt: new Date().toISOString(), hash: '01234567' }] };
      const requests: string[] = [];
      page.on('request', r => requests.push(new URL(r.url()).pathname));
      await page.goto(url + '/#/reports');
      await page.getByText('Find report hashes in Audit').press('Enter');
      await page.getByText('Not anchored yet.', { exact: true }).waitFor();
      await page.locator('td summary').press('Enter');
      await page.getByText(/reportDigest/).waitFor();
      assert.equal(requests.filter(r => r === '/api/audit/status').length, 1);
      assert.equal(requests.includes('/api/audit/verify'), false);
      responses['/audit/status'] = { state: 'stale' };
      await page.getByText('Verify full history').press('Enter');
      await page.getByRole('alert').getByText('Verification stale').or(page.locator('strong[role=alert]')).first().waitFor();
      assert.equal(requests.filter(r => r === '/api/audit/verify').length, 1);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`gateway sign-in keeps local passwords out of the form at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page);
      delete responses['/auth/session'];
      responses['/auth/first-admin'] = { needed: false, gateway: true };
      await page.goto(url + '/#/home');
      await page.getByText(/sign-in and MFA/).waitFor();
      assert.equal(await page.locator('input[type=password]').count(), 0);
      await page.getByRole('button', { name: 'Log in' }).press('Enter');
      await page.getByRole('alert').waitFor();
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`stalled automated review explains why, collapses PR clutter, and keeps request changes and reject available at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses, writes } = await fixture(page, 'admin');
      responses['/auth/session'] = { user: { id: 'alice', role: 'admin' }, tenant: { id: 'test', name: 'Test' } };
      const headSha = 'c'.repeat(40);
      const stalledReason = 'The automated review ended without a verdict (succeeded): Trimtab did not expose pr_review.';
      const pull = {
        id: 'pr17', repo: 'acme/app', number: 17, state: 'open', head: 'agent/movement', base: 'develop', headSha,
        reviewedHeadSha: null, reviewStatus: 'pending_review', url: 'https://github.com/acme/app/pull/17',
        createdAt: now.toISOString(),
        reviewGate: { required: true, blocked: true, reviewerActive: false, stalled: true, reason: stalledReason },
        events: [{ id: 'ev1', kind: 'comment', author: 'alice', body: 'Comment only · Speed up grapple by 25%', occurredAt: now.toISOString() }],
      };
      const longSummary = Array.from({ length: 10 }, (_, i) => `- Bullet point ${i + 1}: adjusted movement parameter calibration across gameplay systems.`).join('\n');
      const merge = {
        ...decision('merge17', 'github.pr.merge'),
        caseId: 'ticket',
        target: { repo: pull.repo, pr: 17, branch: pull.head, taskId: 'abc123' },
        payload: { url: pull.url, draft: true, title: 'Player movement pass', commit: headSha, summary: longSummary },
        waitingForReview: true,
        decisionHold: { kind: 'review', stalled: true, reason: stalledReason },
      };
      const files = Array.from({ length: 5 }, (_, i) => ({
        filename: `src/file-${i + 1}.ts`, status: 'modified', additions: 10, deletions: 2, changes: 12, patch: '@@ -1 +1 @@\n-old\n+new',
      }));
      Object.assign(responses, externalCase(), {
        '/cases/ticket/actions': [merge],
        '/cases/ticket/pull-requests': [pull],
        '/pull-requests/pr17/inspect': {
          pullRequest: pull, live: true, title: 'Player movement pass', draft: true, headSha,
          changedFiles: 5, additions: 50, deletions: 10, files, commits: [], checks: [], checksOverall: 'none', error: null,
        },
      });
      await page.goto(url + '/#/cases/ticket');
      await page.locator('.case-signals').getByText('Review stalled').waitFor();
      await page.locator('.stage-rail .stage-blocked').getByText('Review').waitFor();
      await page.getByText('Automated review ended without a verdict', { exact: true }).waitFor();
      // Exact reviewer diagnostic appears once (inside PR card), not duplicated across summary + decision form.
      assert.equal(await page.getByText(stalledReason, { exact: true }).count(), 1);

      // File diff pills stay collapsed until the user asks to inspect the diff.
      assert.equal(await page.locator('.pr-file-tab').count(), 0);
      await page.getByRole('button', { name: 'Inspect diff' }).click();
      assert.equal(await page.locator('.pr-file-tab').count(), 6);

      // No duplicate Destination/Content table on github.pr.merge, and long summary starts collapsed.
      assert.equal(await page.locator('.action-card .action-data').count(), 0);
      await page.getByRole('button', { name: 'Show full summary' }).click();
      await page.getByText('Bullet point 10').waitFor();

      // Merge approval stays blocked, while earlier comment, Request changes, Reject and Inspect reviewer run remain usable.
      const card = page.locator('.action-card');
      assert.equal(await card.getByRole('button', { name: /Authorize merge/ }).count(), 0);
      assert.equal(await card.getByRole('button', { name: 'Reject' }).isDisabled(), false);
      await card.getByRole('button', { name: 'Use earlier comment' }).click();
      assert.equal(await card.getByLabel('Decision note or requested changes').inputValue(), 'Speed up grapple by 25%');
      assert.equal(await card.getByRole('button', { name: 'Request changes' }).isDisabled(), false);

      // Work history sits on the left on wide viewports and above decisions on mobile.
      const [decBox, histBox] = await Promise.all([
        page.locator('#case-decisions').boundingBox(),
        page.getByRole('region', { name: 'Work history' }).boundingBox(),
      ]);
      assert.ok(decBox && histBox);
      if (width === 390) assert.ok(histBox.y < decBox.y);
      else assert.ok(histBox.x < decBox.x);

      await card.getByRole('button', { name: 'Inspect reviewer run' }).click();
      await page.getByRole('heading', { name: 'Managed agent runs' }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      assert.deepEqual(writes, []);
    });
  }
}

test('admins can delete open and closed cases from the list and case header while auditors see no delete controls', async t => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 }, colorScheme: 'dark' });
  t.after(() => page.close());
  const { responses, writes } = await fixture(page, 'admin');
  const closedCase = {
    ...externalCase()['/cases/ticket'],
    id: 'closed-case', number: 22, title: 'Old closed test case', status: 'closed',
    resolution: { actionId: 'close-1', reason: 'Already implemented', at: now.toISOString() },
  };
  const openSummary = {
    ...externalCase()['/cases/ticket'],
    id: 'open-case', number: 23, title: 'Old open test case', status: 'open',
    queuedCount: 0, failedCount: 0, actionCount: 1, lastActivityAt: now.toISOString(),
    latestRun: null, externalRuns: [], pipelinePaused: false, delivery: { separate: false, events: [] },
  };
  Object.assign(responses, externalCase(), {
    '/cases': [openSummary, { ...openSummary, ...closedCase }],
    '/cases/closed-case': closedCase,
    '/cases/closed-case/actions': [],
    '/cases/closed-case/messages': [],
    '/cases/closed-case/runs': [],
    '/cases/closed-case/external-runs': [],
    '/cases/closed-case/pull-requests': [],
    '/cases/closed-case/artifacts': [],
    '/cases/closed-case/verifications': [],
    '/cases/closed-case/history': { events: [], steps: [], outlook: [] },
    '/cases/closed-case/pipeline': { stage: null, paused: null, triggers: [] },
    '/cases/closed-case/delivery': { separate: false, events: [] },
    '/cases/closed-case/rollback-plan': [],
  });
  await page.route('**/api/cases/*', async route => {
    if (route.request().method() === 'DELETE') {
      writes.push('DELETE ' + new URL(route.request().url()).pathname);
      await route.fulfill({ json: { deleted: true } });
      return;
    }
    await route.fallback();
  });

  await page.goto(url + '/#/cases');
  await page.getByRole('button', { name: 'Delete TT-23' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete case' }).click();
  await page.getByText('Case TT-23 deleted.').waitFor();

  await page.goto(url + '/#/cases/closed-case');
  await page.getByRole('button', { name: 'Delete case' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete case' }).click();
  await page.getByText('Case TT-22 deleted.').waitFor();
  assert.deepEqual(writes, ['DELETE /api/cases/open-case', 'DELETE /api/cases/closed-case']);

  // Auditors must never see Delete buttons.
  responses['/auth/session'] = { user: { id: 'auditor', role: 'auditor' }, tenant: { id: 'test', name: 'Test' } };
  await page.goto(url + '/#/cases');
  await page.reload();
  await page.getByText('Old open test case').waitFor();
  assert.equal(await page.getByRole('button', { name: /Delete/ }).count(), 0);
  await page.goto(url + '/#/cases/closed-case');
  await page.getByText('Old closed test case').waitFor();
  assert.equal(await page.getByRole('button', { name: /Delete/ }).count(), 0);
});

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`unconfirmed callback surfaces recovery action and PR feedback defaults to requesting changes at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page, 'admin');
      const headSha = 'b'.repeat(40);
      const pull = {
        id: 'pr-handoff', caseId: 'ticket', repo: 'acme/app', number: 17, state: 'open',
        head: 'agent/task17-grapple', base: 'develop', headSha, reviewedHeadSha: null,
        reviewStatus: 'pending_review', changesRequested: true,
        url: 'https://github.com/acme/app/pull/17', createdAt: now,
        events: [
          { id: 'ev-note', kind: 'comment', author: 'alice', body: 'Increase grapple speed by 25%', occurredAt: now, fromTrimtab: false },
        ],
      };
      const baseCase = {
        ...externalCase()['/cases/ticket'],
        unconfirmedCallback: { actionId: 'merge-1', actionType: 'github.pr.merge', at: now },
      };
      const startedRuns: Record<string, unknown>[] = [];
      const submittedReviews: Record<string, unknown>[] = [];
      Object.assign(responses, externalCase(), {
        '/auth/session': { user: { id: 'alice', role: 'admin' }, tenant: { id: 'test', name: 'Test' } },
        '/runner': {
          enabled: true,
          repos: ['acme/app'],
          roles: [{ id: 'implementer', description: 'Implements changes', workspace: true }],
        },
        '/cases/ticket': baseCase,
        '/cases/ticket/actions': [],
        '/cases/ticket/external-runs': [{
          id: 'ext-1', reporterId: 'implementer', executionId: 'n8n:76624', attempt: 1,
          status: 'waiting', stage: 'Merge', startedAt: now, lastConfirmedAt: now,
        }],
        '/cases/ticket/pull-requests': [pull],
        '/pull-requests/pr-handoff/inspect': { pullRequest: pull, live: true, headSha, files: [], checks: [], checksOverall: 'none' },
      });
      await page.route('**/api/cases/ticket/runs', async route => {
        if (route.request().method() === 'POST') {
          startedRuns.push(route.request().postDataJSON() as Record<string, unknown>);
          responses['/cases/ticket'] = { ...baseCase, unconfirmedCallback: undefined };
          await route.fulfill({ json: { id: 'run-new', caseId: 'ticket', agentId: 'implementer', status: 'queued' } });
          return;
        }
        await route.fallback();
      });
      await page.route('**/api/pull-requests/pr-handoff/review', async route => {
        submittedReviews.push(route.request().postDataJSON() as Record<string, unknown>);
        await route.fulfill({ json: { id: 'rev-1', kind: 'review', verdict: 'changes_requested', startedRevision: 'trimtab' } });
      });

      await page.goto(url + '/#/cases/ticket');
      await page.locator('.case-signals').getByText('Handoff failed').waitFor();
      await page.getByText('Workflow handoff failed — nothing is running').waitFor();

      // PR feedback form defaults to Request changes (not passive Comment only) and can reuse earlier comment.
      const form = page.locator('.pr-review-form');
      assert.equal(await form.getByRole('combobox', { name: 'Review outcome' }).inputValue(), 'changes_requested');
      await form.getByRole('button', { name: 'Use earlier feedback' }).click();
      assert.equal(await form.locator('textarea').inputValue(), 'Increase grapple speed by 25%');
      await form.getByRole('button', { name: 'Request changes' }).click();
      await page.getByText('Changes requested. Trimtab started the implementer on this pull request.').waitFor();
      assert.equal(submittedReviews.length, 1);
      assert.equal(submittedReviews[0]?.verdict, 'changes_requested');

      // One-click recovery button starts Trimtab's implementer with the PR feedback.
      await page.getByRole('button', { name: 'Revise PR #17 with implementer' }).click();
      await page.getByText('Started Trimtab implementer on PR #17.').waitFor();
      assert.equal(startedRuns.length, 1);
      assert.equal(startedRuns[0]?.agentId, 'implementer');
      assert.equal(startedRuns[0]?.repo, 'acme/app');
      assert.equal(startedRuns[0]?.pr, 17);
      assert.equal(startedRuns[0]?.headSha, headSha);
      assert.match(String(startedRuns[0]?.task ?? ''), /Increase grapple speed by 25%/);

      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
    test(`stalled review and reviewed PR without queued merge expose direct recovery controls at ${width}px in ${colorScheme}`, async t => {
      const page = await browser.newPage({ viewport: { width, height: 850 }, colorScheme });
      t.after(() => page.close());
      const { responses } = await fixture(page, 'admin');
      const headSha = 'd'.repeat(40);
      const pull = {
        id: 'pr-recover', caseId: 'ticket', repo: 'acme/app', number: 17, state: 'open',
        head: 'agent/movement', base: 'develop', headSha, reviewedHeadSha: null,
        reviewStatus: 'pending_review', url: 'https://github.com/acme/app/pull/17', createdAt: now,
        reviewGate: {
          required: true, blocked: true, reviewerActive: false, stalled: true,
          reason: 'Cannot complete automated review: the active policy does not grant pr.review to reviewer. Grant pr.review under Policy.',
        },
        events: [],
      };
      const startedRuns: Record<string, unknown>[] = [];
      let queuedMerges = 0;
      Object.assign(responses, externalCase(), {
        '/auth/session': { user: { id: 'alice', role: 'admin' }, tenant: { id: 'test', name: 'Test' } },
        '/runner': {
          enabled: true,
          repos: ['acme/app'],
          roles: [
            { id: 'implementer', description: 'Implements changes', workspace: true },
            { id: 'reviewer', description: 'Reviews PRs', workspace: true },
          ],
        },
        '/cases/ticket/actions': [],
        '/cases/ticket/external-runs': [],
        '/cases/ticket/pull-requests': [pull],
        '/pull-requests/pr-recover/inspect': { pullRequest: pull, live: true, headSha, files: [], checks: [], checksOverall: 'none' },
      });
      await page.route('**/api/cases/ticket/runs', async route => {
        if (route.request().method() === 'POST') {
          startedRuns.push(route.request().postDataJSON() as Record<string, unknown>);
          await route.fulfill({ json: { id: 'run-rev', caseId: 'ticket', agentId: 'reviewer', status: 'queued' } });
          return;
        }
        await route.fallback();
      });
      await page.route('**/api/pull-requests/pr-recover/merge-proposal', async route => {
        queuedMerges += 1;
        await route.fulfill({ status: 201, json: decision('merge-new', 'pr.merge') });
      });

      // Missing pr.review grant shows the direct access link.
      await page.goto(url + '/#/cases/ticket');
      await page.getByRole('link', { name: 'Grant pr.review' }).waitFor();
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));

      // Stalled review with grant present shows Run reviewer now.
      const stalledPull = {
        ...pull,
        reviewGate: { required: true, blocked: true, reviewerActive: false, stalled: true, reason: 'The automated review ended (failed) without submitting a verdict.' },
      };
      responses['/cases/ticket/pull-requests'] = [stalledPull];
      responses['/pull-requests/pr-recover/inspect'] = { pullRequest: stalledPull, live: true, headSha, files: [], checks: [], checksOverall: 'none' };
      await page.reload();
      await page.getByRole('button', { name: 'Run reviewer now' }).click();
      await page.getByText('Started Trimtab reviewer on PR #17.').waitFor();
      assert.equal(startedRuns.length, 1);
      assert.equal(startedRuns[0]?.agentId, 'reviewer');
      assert.equal(startedRuns[0]?.pr, 17);
      assert.equal(startedRuns[0]?.headSha, headSha);

      // Automated review requesting changes shows Revise PR button and lets human override by approving this commit.
      const autoChangesPull = {
        ...pull,
        reviewedHeadSha: headSha,
        reviewStatus: 'changes_requested',
        reviewSummary: 'Unity tests could not run in sandbox.',
        reviewGate: {
          required: true, blocked: true, reviewerActive: false, overridable: true,
          reason: 'Automated review requested changes. Revise the pull request, or approve this commit to override.',
        },
        events: [{
          id: 'auto-rev-1', kind: 'review', author: 'reviewer', fromTrimtab: true,
          verdict: 'changes_requested', headSha, body: 'Run Unity tests locally.', occurredAt: now,
        }],
      };
      responses['/cases/ticket/pull-requests'] = [autoChangesPull];
      responses['/pull-requests/pr-recover/inspect'] = { pullRequest: autoChangesPull, live: true, headSha, files: [], checks: [], checksOverall: 'none' };
      await page.reload();
      await page.getByText('Automated review requested changes').first().waitFor();
      await page.getByRole('button', { name: 'Revise PR #17 with implementer' }).waitFor();
      const reviewSelect = page.locator('.pr-review-form').getByRole('combobox', { name: 'Review outcome' });
      const approveOption = reviewSelect.locator('option[value="approve"]');
      assert.equal(await approveOption.isDisabled(), false);
      assert.equal(await approveOption.textContent(), 'Approve this commit (override automated review)');

      // Reviewed open PR without a queued merge exposes Queue merge for approval.
      const approvedPull = {
        ...pull,
        reviewedHeadSha: headSha,
        reviewStatus: 'approved',
        reviewGate: { required: true, blocked: false, reviewerActive: false, reason: null },
      };
      responses['/cases/ticket/pull-requests'] = [approvedPull];
      responses['/pull-requests/pr-recover/inspect'] = { pullRequest: approvedPull, live: true, headSha, files: [], checks: [], checksOverall: 'none' };
      await page.reload();
      await page.getByText('PR #17 ready — no merge queued').waitFor();
      await page.getByRole('button', { name: 'Queue merge for approval' }).click();
      await page.getByText('Queued merge proposal for PR #17. Review and approve it below.').waitFor();
      assert.equal(queuedMerges, 1);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    });
  }
}
