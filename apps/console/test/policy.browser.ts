import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { evaluate, parsePolicy } from '@trimtab/policy';
import { caseProgress } from '../src/lib/case-progress.ts';
import { chromium, type Browser, type Page } from 'playwright-core';
import { preview, type PreviewServer } from 'vite';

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
    '/auth/session': { user: { displayName: 'Test operator', role }, tenant: { id: 'test', name: 'Test project' } },
    '/execution/holds': [], '/auth/tenants': [], '/incidents': [], '/actions': [], '/agents': [{ id: 'implementer', status: 'active', description: 'Implements changes' }],
    '/switches': { halt: null, pipeline: null }, '/audit/verify': { ok: true, checked: 1, lastHash: '12345678' },
    '/audit/status': { state: 'current', chain: { ok: true, checked: 1, lastHash: '12345678' } },
    '/ready': { ready: false, issues: ['Offline isolated runner cannot reach MCP'] },
    '/cases/export/delivery': { separate: true, events: [] },
    '/policy': policy,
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
      assert.deepEqual((await save).postDataJSON(), { email, notifyByEmail: true, slackUserId: null, teamsUserId: null });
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
        reviewGate: { blocked: true, reason: 'Waiting for fresh review' },
      };
      const requests: string[] = [];
      page.on('request', request => {
        if (request.url().includes('/inspect?')) requests.push(request.url());
        if (request.url().endsWith('/one/review')) assert.equal(request.postDataJSON().headSha, headSha);
      });
      Object.assign(responses, {
        '/actions': [{ ...decision('merge', 'pr.merge'), target: { repo: pull.repo, pr: 42, base: 'main', headSha }, waitingForReview: true }],
        '/cases': [], '/cases/export/pull-requests': [pull], '/cases/export/verifications': [],
        '/pull-requests/one/inspect': {
          pullRequest: pull, live: true, headSha, files: [{ filename: 'export.ts', status: 'modified', additions: 1, deletions: 1 }],
          checks: [{ id: '1', name: 'lint', conclusion: 'success' }, { id: '2', name: 'unit', conclusion: 'failure' }],
          checksOverall: 'failing', planScope: { revision: 3, outside: ['export.ts'] }, protection: { blocker: 'A passing trusted check is required.' },
        },
        '/pull-requests/one/review': { kind: 'comment' },
      });
      await page.goto(url + '/#/inbox');
      await page.locator('#queue-merge').press('Enter');
      await page.getByText('The commit changed.', { exact: false }).waitFor();
      await page.getByText(/1 path outside scope/).waitFor();
      assert.equal(await page.locator('.pr-check-name').first().innerText(), 'unit');
      assert.ok(await page.getByRole('button', { name: /Authorize merge/ }).isDisabled());
      assert.ok(requests.every(request => request.endsWith('patches=false')));
      await Promise.all([
        page.waitForResponse(response => response.url().includes('patches=true')),
        page.getByRole('button', { name: 'Inspect diff' }).click(),
      ]);
      await page.getByRole('button', { name: 'Request changes' }).click();
      await page.locator('.pr-review-form textarea').fill('Please fix the test.');
      await page.locator('.pr-review-form button[type=submit]').click();
      await page.getByText(/GitHub accepted a comment only/).waitFor();
      assert.deepEqual(writes, ['/pull-requests/one/review']);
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

test('case summaries identify the next step for active, waiting and stopped work', () => {
  const item = { status: 'open', queuedCount: 0, failedCount: 0, pipelinePaused: false, latestRun: null } as const;
  assert.match(caseProgress({ ...item, queuedCount: 1 }), /Waiting for review/);
  assert.match(caseProgress({ ...item, pipelinePaused: true, queuedCount: 1 }), /operator/);
  assert.match(caseProgress({ ...item, failedCount: 1 }), /failed/);
  assert.match(caseProgress({ ...item, status: 'closed' }), /Closed/);
  for (const [status, message] of [
    ['running', /planner is running/], ['failed', /Inspect the run/], ['succeeded', /Review the result/],
  ] as const) {
    assert.match(caseProgress({ ...item, latestRun: { agentId: 'planner', status } }), message);
  }
});

function decision(id: string, type = 'mail.send') {
  return {
    id, revision: 1, caseId: 'export', status: 'queued', riskTier: 'T2', type, agentId: 'planner',
    requestedBy: null, target: { to: id + '@example.com' }, payload: { subject: id, body: 'Test message' },
    reason: 'Consider ' + id, createdAt: '2026-12-10T12:00:00Z', waitingForReview: false,
  };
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
      await page.getByText('Ready for decision').waitFor();
      await page.getByText('Waiting for review', { exact: true }).waitFor();
      const card = page.locator('.action-card');
      for (const id of ['first', 'plan', 'change', 'custom']) {
        const row = page.locator('#queue-' + id);
        await row.press('Enter');
        await card.getByText('Revision 1').waitFor();
        if (auditor) await card.getByText(/As an auditor/).waitFor();
        if (id === 'plan') await card.getByText('Automated review required').first().waitFor();
        if (id === 'change') {
          await card.getByText(/Compared with version 1/).waitFor();
          if (!auditor) await card.getByText(/another person must approve/).waitFor();
        }
        if (id === 'custom' || id === 'first') await card.getByText(id + '@example.com').first().waitFor();
        const approve = card.getByRole('button', { name: /^Approve/ });
        if (auditor) assert.equal(await approve.count(), 0);
        else assert.equal(await approve.isDisabled(), ['plan', 'change'].includes(id));
        if (width === 390) {
          assert.equal(await row.isVisible(), false);
          await page.getByRole('button', { name: 'Back to decisions' }).click();
          await row.waitFor();
        }
      }
      assert.deepEqual(writes, []);
    });
  }
}

for (const colorScheme of ['light', 'dark'] as const) {
  for (const width of [390, 1280]) {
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
        '/audit': { entries: [{ seq: 1, occurredAt: at, actor, eventType: 'case.opened', subject: { type: 'case', id: 'export' }, payload: { title: 'Review export' }, hash: '0123456789' }] },
        '/cases/export/runs': [run, { ...run, id: 'earlier', status: 'succeeded', result: 'Plan ready', error: null }],
        '/cases/export/rollback': [
          { action: { ...decision('sent'), status: 'executed' }, undo: { state: 'possible', how: 'Send retraction', restores: false, accepts: ['body'] } },
          { action: { ...decision('merged', 'pr.merge'), status: 'executed' }, undo: { state: 'not possible', accepts: [] } },
        ],
      });
      for (const path of ['actions', 'messages', 'pull-requests', 'artifacts', 'verifications']) responses['/cases/export/' + path] = [];
      const evidence = { caseId: 'export', id: 'check', recordedBy: actor, createdAt: at, status: 'passed', kind: 'checks',
        summary: 'Synthetic tests', checks: [], screenshots: [{ label: 'Preview image' }], touchedPaths: [] };
      responses['/cases/export/verifications'] = [evidence];
      await page.goto(url + '/#/cases/export');
      await page.getByText(/Awaiting deployment/).waitFor();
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
      await page.getByRole('tab', { name: /Actions & Undo/ }).click();
      await page.getByText(/original mail stays delivered/).waitFor();
      await page.getByText(/Manual follow-up/).first().waitFor();
      await page.getByRole('tab', { name: /Timeline/ }).click();
      await page.getByText('Event details').click();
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
