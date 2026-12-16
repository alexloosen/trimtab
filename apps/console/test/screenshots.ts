import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { concurrentCase, discoveryExample, invoiceConnection, now, tourResponses } from './tour-data.ts';

const requested = process.argv.slice(2);

async function tour(page: Page, url: string, theme: string) {
  const live = concurrentCase();
  const fixtures: Record<string, unknown> = { ...live, ...tourResponses(),
    '/workflow-steps': { configured: false, actionTypes: [], links: [] } };
  const issues: string[] = [];
  page.on('pageerror', error => issues.push(error.message));
  page.setDefaultTimeout(4500);
  await page.clock.setFixedTime(now);
  await page.route('**/*', route => {
    const target = new URL(route.request().url());
    if (target.origin !== url) return route.abort();
    if (!target.pathname.startsWith('/api/')) return route.continue();
    const path = target.pathname.slice(4);
    if (Object.hasOwn(fixtures, path)) return route.fulfill({ json: fixtures[path] });
    issues.push('Missing response for ' + path);
    return route.fulfill({ status: 404, json: { error: 'Unexpected request ' + path } });
  });

  async function open(path: string) {
    await page.goto(url + '/#/' + path);
  }

  async function capture(name: string, heading?: string) {
    if (requested.length && !requested.includes(name)) return;
    const height: Record<string, number> = {
      cockpit: 1150, inbox: 1160, 'policy-change': 960, 'pull-review': 960, 'permission-check': 1060,
      'policy-overview': 720, 'case-actions': 750, 'case-undo': 900, 'role-improvements': 850,
      'settings-hub': 940, 'policy-editor': 712, 'pipeline-preview': 704, 'case-overview': 1150,
      incident: 1170, delivery: 810, outbox: 810, 'project-checklist': 960, 'external-activity': 820,
      'agent-assignments': 1270, 'live-cases': 920, 'activity-phone': 750, 'external-activity-phone': 860,
      workflows: 1510, 'workflow-status': 850,
      'ticket-attention': 1000, 'worker-controls': 1140, 'worker-stop-phone': 850,
      'connect-worker': 1060, 'connect-worker-phone': 1490,
      'workflow-discovery': 900, 'workflow-discovery-phone': 1530,
      'pr-recovery': 1340, 'pr-recovery-phone': 860,
    };
    await page.setViewportSize({ width: name.endsWith('-phone') ? 390 : name === 'case-overview' ? 1920 : 1360, height: height[name] ?? 900 });
    if (heading) {
      await page.getByText(heading, { exact: true }).first().evaluate(element => {
        window.scrollBy(0, element.getBoundingClientRect().top - (element.textContent === 'Actions' ? 152 : 92));
      });
    } else await page.evaluate(() => window.scrollTo(0, 0));
    await page.mouse.move(1, 1);
    await page.evaluate(() => document.fonts.ready);
    assert.deepEqual(issues, []);
    const content = await page.locator('main').innerText();
    assert.doesNotMatch(content, /Something went wrong|Invalid Date|NaN|Unexpected request|undefined/);
    await page.screenshot({ path: 'docs/images/' + name + '-' + theme + '.png', animations: 'disabled' });
    console.log(theme, name);
  }

  try {
    if (!requested.length || requested.some(name => name.startsWith('pr-recovery'))) {
      const original = { ...fixtures };
      const basePull = (tourResponses()['/cases/export/pull-requests'] as Record<string, unknown>[])[0];
      const baseInspect = tourResponses()['/pull-requests/csv/inspect'] as Record<string, unknown>;
      assert.ok(basePull && baseInspect);
      const headSha = String(basePull.headSha);
      const flaggedPull = {
        ...basePull,
        reviewedHeadSha: headSha,
        reviewStatus: 'changes_requested',
        reviewedBy: 'reviewer',
        reviewedAt: new Date(now.getTime() - 4 * 60_000).toISOString(),
        reviewSummary: 'The CSV columns and date formatting match the spec. Benchmark tests could not run inside the sandbox.',
        reviewGate: {
          required: true,
          blocked: true,
          reviewerActive: false,
          overridable: true,
          reason: 'Automated review requested changes. Revise the pull request, or approve this commit to override.',
        },
        events: [{
          id: 'auto-review-1',
          pullRequestId: basePull.id,
          kind: 'review',
          author: 'reviewer',
          fromTrimtab: true,
          verdict: 'changes_requested',
          headSha,
          url: basePull.url,
          occurredAt: new Date(now.getTime() - 4 * 60_000).toISOString(),
          body: '**Automated review — Changes requested**\n\nThe CSV columns and date formatting match the spec. Benchmark tests could not run inside the sandbox.\n\n1. test/export.test.ts:42 — Run the local benchmark suite and record timing before merging.',
        }],
      };
      const baseActions = (tourResponses()['/cases/export/actions'] as { type?: string; status?: string }[])
        .filter(action => !(action.type === 'pr.merge' && action.status === 'queued'));
      fixtures['/cases/export/actions'] = baseActions;
      fixtures['/cases/export/pull-requests'] = [flaggedPull];
      fixtures['/pull-requests/csv/inspect'] = {
        ...baseInspect,
        pullRequest: flaggedPull,
        headSha,
        checksOverall: 'passing',
        checks: [
          { name: 'Unit tests', status: 'completed', conclusion: 'success', url: null },
          { name: 'Lint', status: 'completed', conclusion: 'success', url: null },
        ],
        protection: undefined,
        planScope: undefined,
      };
      await open('cases/export');
      await page.getByText('Automated review requested changes').first().waitFor();
      await page.getByRole('button', { name: 'Revise PR #17 with implementer' }).waitFor();
      const reviewSelect = page.locator('.pr-review-form').getByRole('combobox', { name: 'Review outcome' });
      await reviewSelect.selectOption('approve');
      await page.getByText(/Overrides the automated reviewer findings/).waitFor();
      await capture('pr-recovery');
      await capture('pr-recovery-phone');
      if (requested.length && requested.every(name => name.startsWith('pr-recovery'))) return;
      Object.assign(fixtures, original);
      await page.goto('about:blank');
      await page.setViewportSize({ width: 1360, height: 900 });
    }
    if (!requested.length || requested.some(name => name.startsWith('decision-states'))) {
      const original = { ...fixtures };
      const active = live['/cases'][0];
      assert.ok(active);
      const idle = { ...active, queuedCount: 0, latestRun: null, stage: null, externalRuns: [] };
      fixtures['/actions'] = live['/cases/ticket/actions'];
      fixtures['/cases'] = [
        { ...idle, id: 'export', title: 'Export workout history as CSV', number: 41, externalRef: 'FIT-41', changesRequested: true },
        { ...idle, id: 'dates', title: 'Preserve dates across time zones', number: 44, externalRef: 'FIT-44',
          decisionHolds: [{ kind: 'review', reason: 'Automated review is running on the current commit.' }],
          externalRuns: [{ ...active.externalRuns[0], reportedAgent: 'reviewer', stage: 'Reviewing' }] },
        { ...idle, queuedCount: 1, attention: { nextDecisionId: 'approval', failedChecks: 0 } },
      ];
      await open('cases');
      await page.getByText('Changes requested', { exact: true }).waitFor();
      await page.getByText('Reviewing', { exact: true }).waitFor();
      assert.equal(await page.getByText('Awaiting review', { exact: true }).count(), 0);
      await page.getByText('Waiting for decision', { exact: true }).waitFor();
      await page.getByText('Open next decision').waitFor();
      await capture('decision-states');
      await capture('decision-states-phone');
      if (requested.length && requested.every(name => name.startsWith('decision-states'))) return;
      Object.assign(fixtures, original);
      await page.goto('about:blank');
      await page.setViewportSize({ width: 1360, height: 900 });
    }
    if (!requested.length || requested.some(name => name.startsWith('case-status'))) {
      const original = { ...fixtures };
      const active = live['/cases'][0];
      assert.ok(active);
      const ticket = { taskId: '44', listId: '2', version: 'v100', requestRevision: 1, status: 'Complete',
        terminal: true, closeStatus: 'Complete', confirmedAt: now.toISOString() };
      fixtures['/cases'] = [{ ...active, queuedCount: 0, externalRuns: active.externalRuns.slice(0, 1) },
        { ...active, id: 'answered', title: 'Export workout history as CSV', number: 44,
          source: 'clickup', externalRef: 'clickup:44', status: 'closed', ticket,
          resolution: { reason: 'Already implemented · Instructions posted', at: now.toISOString(), actionId: 'close' },
          queuedCount: 0, latestRun: null, stage: null, externalRuns: [] },
        { ...active, id: 'waiting', title: 'Add a compact view', number: 45, externalRef: 'FIT-45',
          externalRuns: active.externalRuns.slice(1) }];
      await open('cases');
      await page.getByText('Export workout history as CSV', { exact: false }).first().waitFor();
      await capture('case-status');
      await capture('case-status-phone');
      if (requested.length && requested.every(name => name.startsWith('case-status'))) return;
      Object.assign(fixtures, original);
      await page.goto('about:blank');
      await page.setViewportSize({ width: 1360, height: 900 });
    }
    if (!requested.length || requested.some(name => name.startsWith('workflow-discovery'))) {
      const original = { ...fixtures };
      const { workflow, draft, overview } = discoveryExample();
      fixtures['/workflows'] = [];
      fixtures['/workflow-steps'] = overview;
      fixtures['/workflow-steps/discover'] = [workflow];
      fixtures['/agents'] = [{ id: draft.reporterId, status: 'active', hasToken: true }];
      await open('settings/workflows');
      await page.getByRole('button', { name: 'Discover workflows' }).click();
      await page.getByRole('combobox', { name: 'Workflow', exact: true }).selectOption(workflow.id);
      await page.getByRole('combobox', { name: 'Workflow step', exact: true }).selectOption(draft.nodeId);
      await page.getByLabel('Reporting worker').selectOption(draft.reporterId);
      await page.getByLabel('Ticket step key').fill(draft.step);
      await page.getByLabel('What should Trimtab do?').selectOption('govern');
      await page.getByLabel('Action under policy').selectOption('ticket.comment');
      await capture('workflow-discovery');
      await capture('workflow-discovery-phone');
      if (requested.length && requested.every(name => name.startsWith('workflow-discovery'))) return;
      Object.assign(fixtures, original);
      await page.goto('about:blank');
      await page.setViewportSize({ width: 1360, height: 900 });
    }
    if (!requested.length || requested.some(name => name === 'connect-worker' || name === 'connect-worker-phone')) {
      const original = { ...fixtures };
      fixtures['/workflows'] = [];
      fixtures['/agents'] = [{ id: 'ticket-reviewer', status: 'active', hasToken: true }];
      await open('settings/workflows');
      await page.getByRole('button', { name: 'Connect a worker' }).click();
      await page.getByLabel('Worker credential').selectOption('ticket-reviewer');
      await page.getByText('Put a write under policy').click();
      await capture('connect-worker');
      await page.getByText('Put a write under policy').click();
      await capture('connect-worker-phone');
      await page.getByText('Close guide').click();
      Object.assign(fixtures, original);
      if (requested.length && requested.every(name => name.startsWith('connect-worker'))) return;
      await page.setViewportSize({ width: 1360, height: 900 });
    }
    if (!requested.length || requested.some(name => ['ticket-attention', 'worker-controls', 'worker-stop-phone'].includes(name))) {
      const original = { ...fixtures };
      const ticket = live['/cases'][0];
      const worker = live['/cases/ticket/external-runs'][0];
      assert.ok(worker && ticket);
      const source = { trigger: 'schedule', scheduler: 'n8n', intervalMinutes: 5, worker: 'Ticket bridge',
        queue: 'Candidates', requiredLabel: 'ready', excludedLabels: ['in progress', 'review'] };
      const control = { canStop: true, observation: { version: 18, labels: ['ready'], at: worker.lastConfirmedAt } };
      const claim = { step: 'implementation', requestRevision: 3, outcome: 'start' };
      const history = live['/cases/ticket/history'];
      const runs = [{ ...worker, claim, control, origin: { kind: 'reported', ...source } },
        { ...live['/cases/ticket/external-runs'][1], origin: { kind: 'connection', name: 'Design review' } }];
      fixtures['/actions'] = live['/cases/ticket/actions'];
      fixtures['/cases'] = [{ ...ticket, repository: 'example/fitness', externalRuns: runs,
        attention: { failedChecks: 0, nextDecisionId: 'approval', cost: { attempts: 3, measured: 1, usd: 1.25, incomplete: true } } }];
      fixtures['/cases/ticket/external-runs'] = runs;
      fixtures['/cases/ticket/history'] = { ...history, events: [
        ...history.events.slice(0, 2),
        { ...history.events[2], seq: 36, executionId: worker.executionId, agent: null, stage: 'Preparing worker',
          source, step: claim.step, requestRevision: 3 },
        ...history.events.slice(2).map(event => ({ ...event, seq: event.seq + 1 })),
      ], outlook: [{ runId: worker.id, step: claim.step, revision: 3, status: 'running', control,
        same: 'already_running', next: 'needs_reconciliation', unresolved: false }] };
      fixtures['/cases/ticket/actions'] = live['/cases/ticket/actions'].map(action => ({
        ...action, configuredExecutor: { id: 'n8n', mode: 'real' },
      }));
      await open('home');
      await page.getByText('Parallel review').waitFor();
      await capture('ticket-attention');
      await open('cases/ticket');
      const current = page.getByRole('region', { name: 'Current activity' });
      await current.getByText('What happens on the next poll?').click();
      await current.getByText('Workflow roles').click();
      await capture('worker-controls');
      await current.getByRole('button', { name: 'Request stop' }).click();
      await page.getByLabel('Reason for stopping').fill('Please check the branch before editing.');
      await capture('worker-stop-phone');
      await page.keyboard.press('Escape');
      Object.assign(fixtures, original);
      if (requested.length && requested.every(name => ['ticket-attention', 'worker-controls', 'worker-stop-phone'].includes(name))) return;
      await page.setViewportSize({ width: 1360, height: 900 });
    }
    await open('home');
    await page.getByText('Needs attention').waitFor();
    await capture('cockpit');
    await open('cases');
    await page.getByText('reviewer · Approval').waitFor();
    await capture('live-cases');
    await capture('activity-phone');
    await page.setViewportSize({ width: 1360, height: 900 });
    await open('inbox');
    await page.getByText('sam@example.com', { exact: true }).first().waitFor();
    await capture('inbox');
    await page.locator('#queue-change').click();
    await page.getByText(/Compared with version 4/).waitFor();
    await capture('policy-change');
    assert.equal(await page.locator('#queue-merge').count(), 0);
    await open('cases/export');
    await page.getByText('Awaiting automated review', { exact: true }).waitFor();
    await page.getByText('Include the workout date and duration.').waitFor();
    await page.getByText(/1 path outside scope/).first().waitFor();
    await capture('case-overview');
    await capture('pull-review', 'Waiting for review (1)');
    if (requested.length && requested.every(name =>
      ['cockpit', 'live-cases', 'activity-phone', 'inbox', 'policy-change', 'pull-review', 'case-overview'].includes(name))) return;
    await page.getByRole('button', { name: /My decisions/ }).click();
    await page.getByText('View proposal', { exact: true }).click();
    await page.getByText('Should the CSV include the date and duration of every workout?').waitFor();
    await capture('case-decision', 'Work history');
    await page.getByRole('tab', { name: /Actions & Undo/ }).click();
    await page.getByText('Rollback preview').waitFor();
    await capture('case-actions', 'Actions');
    await capture('case-undo', 'Rollback preview');
    await page.getByRole('tab', { name: /Timeline/ }).click();
    await page.getByText('Event details').first().click();
    await capture('case-timeline', 'All recorded events and policy versions, newest first. Overview shows the main steps in working order.');
    await open('cases/ticket');
    await page.getByRole('region', { name: 'External activity' }).getByText(/implementer/).waitFor();
    await page.getByRole('button', { name: 'Inspect runs' }).waitFor();
    await capture('external-activity');
    await capture('external-activity-phone');
    await page.setViewportSize({ width: 1360, height: 900 });
    await page.getByRole('button', { name: 'Pause new starts' }).click();
    await page.getByRole('dialog').getByLabel('Reason for this change').fill('Check the first result before starting more work.');
    await capture('case-hold');
    await page.keyboard.press('Escape');
    await open('cases/theme');
    await page.getByText('staging · verified').click();
    await capture('delivery');
    await open('agents');
    await page.getByText('issue-sync', { exact: true }).waitFor();
    await capture('agent-assignments');
    await open('agents/clarifier');
    await page.getByText('Approve & apply').waitFor();
    await capture('role-improvements', 'Learning & role improvements');
    fixtures['/execution/holds'] = ['ticket.close'];
    await open('outbox');
    await page.getByText('Required integrations unavailable').waitFor();
    await page.getByText('Workout history export').waitFor();
    await capture('outbox');
    fixtures['/execution/holds'] = [];
    await open('settings/overview');
    await page.getByRole('button', { name: 'Simulate approval' }).click();
    await page.getByText(/Nothing was sent/).waitFor();
    await capture('settings-hub');
    await page.getByRole('button', { name: 'Set up a project' }).click();
    await page.getByText('Assign a workspace role').waitFor();
    await capture('project-checklist');
    fixtures['/workflows'] = [];
    fixtures['/agents'] = [{ id: 'invoices', status: 'active', hasToken: true }];
    await open('settings/workflows');
    await page.getByRole('button', { name: 'New connection' }).click();
    await page.getByLabel('Reporting agent').selectOption(invoiceConnection.reporterId);
    await page.getByLabel('Sample columns and one row').fill(
      'number, label, link, region, total, revision\nINV-42, December supplies, https://example.org/invoices/42, West, 125, 1',
    );
    await page.getByLabel('Business reference').selectOption(invoiceConnection.reference);
    await page.getByLabel('Case title').selectOption(invoiceConnection.title);
    await page.getByLabel('Source link').selectOption('link');
    await page.getByRole('checkbox', { name: 'region' }).check();
    await page.getByRole('checkbox', { name: /Require approval/ }).check();
    await page.getByText(/Amount 125 · Requires approval/).waitFor();
    await capture('workflows');
    await capture('workflows-phone', 'What Trimtab will store');
    await page.setViewportSize({ width: 1360, height: 900 });
    fixtures['/workflows'] = [invoiceConnection];
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.getByText('Approval enabled').waitFor();
    await page.getByText('Disconnect safely').click();
    assert.ok(await page.getByRole('button', { name: 'Disconnect', exact: true }).isDisabled());
    await capture('workflow-status');
    fixtures['/agents'] = tourResponses()['/agents'];
    await open('settings/pipeline');
    await page.getByText('Preview an event').click();
    await page.getByRole('button', { name: 'Preview matches' }).click();
    await page.getByText(/Engineering guidelines v3/).waitFor();
    await capture('pipeline-preview', 'Preview an event');
    await open('audit');
    await page.getByText('Chain intact.').waitFor();
    await capture('audit-log');
    await open('incidents/repeat');
    await page.getByText('Affected work').waitFor();
    await capture('incident');
    await open('policy');
    await page.getByRole('link', { name: 'Check a permission' }).waitFor();
    await capture('policy-overview');
    await open('policy/check');
    await page.getByRole('combobox', { name: 'Agent' }).selectOption('implementer');
    await page.getByRole('combobox', { name: 'Action' }).selectOption('git.push');
    await page.getByLabel('repo', { exact: true }).fill('example/fitness');
    const branch = page.getByLabel('branch', { exact: true });
    await branch.fill('agent/csv-export');
    await branch.press('Enter');
    await page.getByText(/Applicable limits/).click();
    await capture('permission-check');
    await open('policy?edit=budgets');
    await page.getByLabel('Max actions').nth(1).fill('20');
    await page.getByRole('button', { name: 'Simulate impact' }).click();
    await page.getByText(/implementer · git.push/).click();
    await page.getByLabel('What changes and why').fill('Review pushes after 20 per agent per hour to catch unexpected retries.');
    await page.getByText(/incomplete, excluded/).click();
    await capture('policy-editor', 'Review impact · read-only replay');
  } catch (error) {
    console.error(issues, (await page.locator('body').innerText()).slice(0, 1800));
    throw error;
  }
}

const server = await preview({ root: 'apps/console', configFile: false, preview: { host: '127.0.0.1', port: 0 } });
try {
  const address = server.httpServer.address();
  assert.ok(address && typeof address !== 'string');
  const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
  try {
    for (const colorScheme of ['light', 'dark'] as const) {
      const page = await browser.newPage({ viewport: { width: 1360, height: 900 }, colorScheme, timezoneId: 'UTC', locale: 'en-GB' });
      await tour(page, 'http://127.0.0.1:' + address.port, colorScheme);
      await page.close();
    }
  } finally {
    await browser.close();
  }
} finally {
  await server.close();
}
