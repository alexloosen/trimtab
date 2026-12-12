import assert from 'node:assert/strict';
import { chromium, type Page } from 'playwright-core';
import { preview } from 'vite';
import { now, tourResponses } from './tour-data.ts';

async function tour(page: Page, url: string, theme: string) {
  const fixtures = tourResponses();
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
    const height: Record<string, number> = {
      cockpit: 750, inbox: 1160, 'policy-change': 960, 'pull-review': 960, 'permission-check': 1060,
      'policy-overview': 720, 'case-actions': 750, 'case-undo': 900, 'role-improvements': 850,
      'settings-hub': 940, 'policy-editor': 712, 'pipeline-preview': 704, 'case-overview': 1150,
      incident: 1170, delivery: 760, outbox: 810, 'project-checklist': 960,
    };
    await page.setViewportSize({ width: 1360, height: height[name] ?? 900 });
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
    await open('home');
    await page.getByText('Needs attention').waitFor();
    await capture('cockpit');
    await open('inbox');
    await page.getByText('sam@example.com', { exact: true }).first().waitFor();
    await capture('inbox');
    await page.locator('#queue-change').click();
    await page.getByText(/Compared with version 4/).waitFor();
    await capture('policy-change');
    await page.locator('#queue-merge').click();
    await page.getByText(/1 path outside scope/).waitFor();
    await capture('pull-review');
    await open('cases/export');
    await page.getByText(/Awaiting deployment/).waitFor();
    await page.getByText(/1 path outside scope/).first().waitFor();
    await capture('case-overview');
    await page.getByRole('tab', { name: /Actions & Undo/ }).click();
    await page.getByText('Rollback preview').waitFor();
    await capture('case-actions', 'Actions');
    await capture('case-undo', 'Rollback preview');
    await page.getByRole('tab', { name: /Timeline/ }).click();
    await page.getByText('Event details').first().click();
    await capture('case-timeline', 'Straight from the audit log: who did what, under which policy version.');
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
