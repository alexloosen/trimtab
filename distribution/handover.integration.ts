import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Page } from 'playwright-core';
import { CSRF_HEADER, SESSION_COOKIE } from '../apps/server/src/routes/auth.ts';
import { httpsFixture } from './https-fixture.ts';
import { availablePort, unpack } from './package-fixture.ts';

function localDocker() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    /^(SystemRoot|Path|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|ProgramFiles|DOCKER_CONTEXT|DOCKER_CONFIG)$/i.test(name)));
  const docker = (args: string[], input?: string) =>
    execFileSync('docker.exe', args, { env: { ...env, COMPOSE_DISABLE_ENV_FILE: '1', POSTGRES_PASSWORD: 'unused' },
      input, windowsHide: true, encoding: 'utf8', timeout: 60_000 });
  const host = docker(['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}']).trim();
  assert.match(host, /^npipe:\/\/\/\/\.\/pipe\//i, 'Use a local Docker Desktop context for the handover test.');
  docker(['image', 'inspect', 'postgres:17-alpine', '--format', '{{.Id}}']);
  return { docker, env };
}

async function installation(t: TestContext) {
  const { docker, env } = localDocker();
  const [serverPort, postgresPort] = await Promise.all([availablePort(), availablePort()]);
  const folder = mkdtempSync(join(tmpdir(), 'trimtab-handover-'));
  let supervisor: ChildProcessWithoutNullStreams | undefined;
  let originalConfig: string | undefined;
  let diagnostics = '';
  t.after(cleanup);
  unpack(folder);
  const entry = join(folder, 'rehearsal.ts');
  // Use the packaged launcher with private ports and a disposable database. Do not load a developer .env.
  const endpoints = { serverPort, postgresPort, database: 'trimtab_test' };
  const launcher = readFileSync(join(folder, 'start.ts'), 'utf8');
  assert.ok(launcher.includes('launch(process.argv.slice(2))'));
  writeFileSync(entry, launcher.replace('launch(process.argv.slice(2))', `launch(process.argv.slice(2), ${JSON.stringify(endpoints)})`));
  function data(name: string) {
    return join(folder, 'data', name);
  }

  function projectName() {
    // Only the fresh ZIP's randomly named project may be stopped or removed by this test.
    const file = existsSync(data('installation.json')) ? 'installation.json' : 'setup-pending.json';
    const { project } = JSON.parse(readFileSync(data(file), 'utf8')) as { project: string };
    assert.match(project, /^trimtab-[a-f0-9]{12}$/);
    return project;
  }

  function compose(...args: string[]) {
    // The first Compose file owns the disposable volume. Later launches require it to already exist.
    originalConfig ??= readFileSync(data('compose.yaml'), 'utf8');
    assert.match(originalConfig, /POSTGRES_DB: trimtab_test\n/);
    docker(['compose', '-p', projectName(), '-f', '-', ...args], originalConfig);
  }

  async function ready(restarting = false) {
    for (let i = 0; i < 240; i++) {
      assert.equal(supervisor?.exitCode, null, diagnostics);
      const health = await fetch(`http://127.0.0.1:${serverPort}/api/health`, { signal: AbortSignal.timeout(1000) })
        .catch(() => undefined);
      if (health?.ok && (!restarting || diagnostics.includes('Restarting the server'))) return;
      await delay(250);
    }
    assert.fail('Timed out waiting for the packaged server. ' + diagnostics);
  }

  function start(service: boolean, environment = env) {
    diagnostics = '';
    supervisor = spawn(process.execPath, [entry, ...(service ? ['--service'] : [])],
      { env: environment, cwd: tmpdir(), windowsHide: true });
    supervisor.stdout.on('data', chunk => {
      if (String(chunk).includes('Restarting the server')) diagnostics += 'Restarting the server\n';
    });
    supervisor.stderr.on('data', chunk => { diagnostics += String(chunk); });
    supervisor.stdin.end();
    return supervisor;
  }

  async function interruptSetup() {
    // Fail before provisioning Postgres without stopping Docker or changing its active context.
    const unavailable = { ...env, DOCKER_CONTEXT: 'missing-' + randomBytes(8).toString('hex') };
    const [exit] = await once(start(false, unavailable), 'close', { signal: AbortSignal.timeout(30_000) });
    assert.equal(exit, 1);
    assert.match(diagnostics, /Start Docker Desktop/);
    assert.doesNotMatch(diagnostics, /node:internal|Command failed/);
    assert.equal(existsSync(data('setup-pending.json')), false);
    assert.equal(existsSync(data('installation.json')), false);
  }

  async function boot(service = false) {
    start(service);
    await ready();
    assert.ok(existsSync(data('installation.json')));
    assert.equal(existsSync(data('setup-pending.json')), false);
    return projectName();
  }

  async function stopDatabase() {
    assert.ok(supervisor);
    const stopped = once(supervisor, 'exit', { signal: AbortSignal.timeout(30_000) });
    compose('stop', 'database');
    const [exit] = await stopped;
    assert.equal(exit, 1, 'The service manager must see a failure after the database lock is lost.');
  }

  async function checkMissingKey(restart: () => Promise<unknown>) {
    assert.ok(supervisor);
    const key = data('secret.key');
    const backup = data('key.backup');
    renameSync(key, backup);
    const stopped = once(supervisor, 'exit', { signal: AbortSignal.timeout(30_000) });
    await restart();
    const [exit] = await stopped;
    assert.equal(exit, 1);
    assert.match(diagnostics, /Restore the settings key/);
    assert.equal(existsSync(key), false);
    renameSync(backup, key);
    await boot(true);
  }

  async function checkMissingVolume() {
    await stopDatabase();
    compose('down', '--volumes');
    const volume = projectName() + '_database';
    const volumes = () => docker(['volume', 'ls', '-q', '--filter', 'name=' + volume]).trim();
    assert.equal(volumes(), '');
    const [exit] = await once(start(true), 'exit', { signal: AbortSignal.timeout(30_000) });
    assert.equal(exit, 1, 'Starting without the original volume must fail.');
    assert.equal(volumes(), '');
    assert.equal(existsSync(data('setup-code.txt')), false);
  }

  function cleanup() {
    if (supervisor?.pid && supervisor.exitCode === null && supervisor.signalCode === null) {
      execFileSync('taskkill.exe', ['/pid', String(supervisor.pid), '/T', '/F'], { windowsHide: true });
    }
    if (existsSync(data('compose.yaml'))) compose('down', '--volumes');
    rmSync(folder, { recursive: true, force: true, maxRetries: 5 });
  }
  const pairingTool = join(folder, 'Pair Trimtab.exe');
  return { serverPort, pairingTool, interruptSetup, boot, data, ready, stopDatabase, checkMissingKey, checkMissingVolume };
}

async function credentials(page: Page) {
  const session = (await page.context().cookies()).find(cookie => cookie.name === SESSION_COOKIE);
  assert.ok(session?.secure && session.httpOnly && session.sameSite === 'Strict');
  return { cookie: SESSION_COOKIE + '=' + session.value, [CSRF_HEADER]: 'handover' };
}

test('a fresh Windows installation keeps both HTTPS sessions and the invoice across supervised and cold restarts',
  { skip: process.platform !== 'win32', timeout: 300_000 }, async t => {
    const app = await installation(t);
    await app.interruptSetup();
    const project = await app.boot();
    const local = 'http://127.0.0.1:' + app.serverPort;
    const proxy = await httpsFixture(app.serverPort, app.data('test-lan.bin'));
    t.after(proxy.close);
    const browser = await chromium.launch({ args: proxy.chromeArgs,
      ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }) });
    t.after(() => browser.close());
    const admin = await browser.newPage({ viewport: { width: 1280, height: 850 }, colorScheme: 'light' });
    const auditor = await browser.newPage({ viewport: { width: 390, height: 850 }, colorScheme: 'dark' });
    for (const page of [admin, auditor]) {
      page.setDefaultTimeout(15_000);
      await page.route('**/*', route => [local, proxy.origin].includes(new URL(route.request().url()).origin) ? route.continue() : route.abort());
    }
    await admin.goto(local);
    await admin.getByLabel('Setup code').fill(readFileSync(app.data('setup-code.txt'), 'utf8').trim());
    await admin.getByLabel('User id').fill('operator');
    await admin.getByLabel('Name', { exact: true }).fill('Test operator');
    const password = randomBytes(24).toString('hex');
    await admin.getByLabel(/Password \(at least/).fill(password);
    await admin.getByLabel('Password again').fill(password);
    await admin.getByRole('button', { name: 'Create admin and log in' }).click();
    await admin.getByLabel('Setup code').waitFor({ state: 'hidden' });
    const manage = proxy.client(await credentials(admin));
    assert.equal(existsSync(app.data('setup-code.txt')), false);
    await proxy.verifyDesktop(app.pairingTool);
    const user = await manage<{ password: string }>('POST', '/users',
      { id: 'observer', displayName: 'Test observer', role: 'auditor' }, 201);
    await auditor.goto(proxy.origin);
    await auditor.getByLabel('User id').fill('observer');
    await auditor.getByLabel('Password').fill(user.password);
    await auditor.getByRole('button', { name: 'Log in' }).click();
    await auditor.getByLabel('User id').waitFor({ state: 'hidden' });
    const observe = proxy.client(await credentials(auditor));
    await observe('POST', '/server/restart', undefined, 403);
    await manage('PUT', '/settings', { changes: [{ key: 'var:HANDOVER', value: randomBytes(16).toString('hex') }] });
    const { token } = await manage<{ token: string }>('POST', '/agents', { id: 'invoices' }, 201);
    const { id } = await manage<{ id: string }>('POST', '/workflows', {
      name: 'Invoice intake', reporterId: 'invoices', reference: 'number', title: 'label', fields: [],
    });
    const report = proxy.client({ authorization: 'Bearer ' + token });
    const path = '/workflows/' + id;
    await report('POST', path + '/probe');
    const sample = { execution: '1', workflow: 'invoice', data: { number: 'INV-42', label: 'Shared invoice' } };
    const run = await report<{ caseId: string; externalRunId: string }>('POST', path + '/start', sample);
    const caseUrl = proxy.origin + '/#/cases/' + run.caseId;
    for (const page of [admin, auditor]) {
      await page.goto(caseUrl);
      await page.getByText('Shared invoice', { exact: true }).first().waitFor();
      await page.locator('.case-activity').getByText(/Workflow · Workflow started/).waitFor();
      await page.getByRole('tab', { name: /Actions & Undo/ }).click();
      assert.equal(await page.getByText('Restart or delete').count(), page === admin ? 1 : 0);
      await page.getByRole('tab', { name: /Overview/ }).click();
    }

    const settings = () => manage<{ startedAt: string; variables: { name: string }[] }>('GET', '/settings');
    const before = await settings();
    await manage('POST', '/server/restart', undefined, 202);
    await app.ready(true);
    assert.notEqual((await settings()).startedAt, before.startedAt);
    assert.ok(existsSync(app.data('audit-anchors.jsonl')));
    await app.stopDatabase();
    await Promise.all([admin, auditor].map(page => page.getByText(/Console offline/).waitFor()));
    assert.equal(await app.boot(true), project);
    assert.ok((await settings()).variables.some(v => v.name === 'HANDOVER'));
    await report('POST', path + '/report', { runId: run.externalRunId, sequence: 2, event: 'progress' });
    for (const page of [admin, auditor]) {
      await page.locator('.case-activity').getByText(/Workflow · Processing/).waitFor();
      await page.close();
    }
    await report('POST', path + '/report', { runId: run.externalRunId, sequence: 3, event: 'succeeded' });
    assert.equal((await report<{ outcome: string }>('POST', path + '/start', sample)).outcome, 'already_reported');
    await manage('POST', path + '/disconnect');
    const restart = await observe<{ entries: { actor: { id: string } }[] }>('GET', '/audit?eventType=server.restart_requested');
    assert.deepEqual(restart.entries.map(entry => entry.actor.id), ['operator']);
    await app.checkMissingKey(() => manage('POST', '/server/restart', undefined, 202));
    assert.ok((await settings()).variables.some(v => v.name === 'HANDOVER'));
    const verified = await observe<{ ok: boolean; lastSeq: number }>('GET', '/audit/verify');
    assert.equal(verified.ok, true);
    t.diagnostic('Verified through audit entry ' + verified.lastSeq);
    await app.checkMissingVolume();
  });
