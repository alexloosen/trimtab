import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { testDatabaseUrl } from '@trimtab/db/testing';
import { chromium } from 'playwright-core';
import { SESSION_COOKIE } from '../apps/server/src/routes/auth.ts';
import { apiClient, useTestApp } from '../apps/server/test/helpers.ts';

const context = useTestApp();
const api = apiClient(context);

async function availablePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  assert.ok(address && typeof address !== 'string');
  socket.close();
  await once(socket, 'close');
  return address.port;
}

test('two roles share the unpacked server across a restart and closing both clients never stops reporting',
  { skip: process.platform !== 'win32', timeout: 240_000 }, async t => {
    const folder = mkdtempSync(join(tmpdir(), 'trimtab-package-'));
    const archive = resolve('dist/Trimtab-Windows.zip');
    const port = await availablePort();
    const url = 'http://127.0.0.1:' + port;
    const browser = await chromium.launch(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' });
    let server: ReturnType<typeof spawn> | undefined;
    async function stop() {
      if (server && server.exitCode === null && server.signalCode === null) {
        const ended = once(server, 'exit');
        server.kill();
        await ended;
      }
    }
    t.after(async () => {
      await browser.close();
      await stop();
      rmSync(folder, { recursive: true, force: true });
    });
    execFileSync('powershell.exe', ['-NonInteractive', '-Command',
      'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:ARCHIVE, $env:TARGET)'],
    { env: { ...process.env, ARCHIVE: archive, TARGET: folder }, windowsHide: true });
    for (const name of ['.env', '.git', 'data', 'apps/console/src', 'node_modules/typescript']) {
      assert.equal(existsSync(join(folder, name)), false, name);
    }
    execFileSync(process.execPath, ['start.ts', '--verify'], { cwd: folder, windowsHide: true });
    async function boot() {
      // Only a disposable database and the extracted files. No local tenant or worker environment.
      server = spawn(process.execPath, ['apps/server/src/server.ts'], { cwd: folder, windowsHide: true,
        env: { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: tmpdir(), TMP: tmpdir(),
          DATABASE_URL: testDatabaseUrl(), PORT: String(port), HOST: '127.0.0.1', TRIMTAB_PUBLIC_URL: url,
          TRIMTAB_PIPELINE: 'off', TRIMTAB_RUNNER: 'off' } });
      server.stdout?.resume();
      let error = '';
      server.stderr?.on('data', chunk => { error += String(chunk); });
      for (let i = 0; i < 120; i++) {
        assert.equal(server.exitCode, null, error);
        const ready = await fetch(url).catch(() => undefined);
        if (ready?.ok) return;
        await delay(250);
      }
      assert.fail('Server did not start. ' + error);
    }

    const token = await api.registerAgent('reporter');
    const { id } = await api.openCase('Shared invoice');
    const report = async (sequence: number, status: string, stage: string) => {
      const result = await fetch(url + '/api/cases/' + id + '/external-runs', {
        method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify({ executionId: 'n8n:100', attempt: 1, sequence, status, stage }),
      });
      assert.equal(result.status, 200);
      return result.json() as Promise<{ recorded: boolean }>;
    };
    async function view(role: 'admin' | 'auditor') {
      const page = await browser.newPage({ viewport: { width: role === 'admin' ? 1280 : 390, height: 850 },
        colorScheme: role === 'admin' ? 'light' : 'dark' });
      await page.context().addCookies([{ name: SESSION_COOKIE, value: context.sessions[role], url }]);
      page.setDefaultTimeout(15_000);
      await page.goto(url + '/#/cases/' + id);
      await page.getByText('Shared invoice', { exact: true }).first().waitFor();
      assert.equal(await page.getByText('Restart or delete').count(), role === 'admin' ? 1 : 0);
      return page;
    }
    await boot();
    await report(1, 'running', 'Preparing invoice');
    const pages = await Promise.all([view('admin'), view('auditor')]);
    for (const page of pages) await page.getByText(/Workflow · Preparing invoice/).waitFor();
    await stop();
    await Promise.all(pages.map(page => page.getByText(/Console offline/).waitFor()));
    await boot();
    await report(2, 'running', 'Checking totals');
    for (const page of pages) {
      await page.getByText(/Workflow · Checking totals/).waitFor();
      await page.getByText(/Console offline/).waitFor({ state: 'hidden' });
      await page.close();
    }
    await report(3, 'succeeded', 'Invoice checked');
    assert.equal((await report(1, 'running', 'Preparing invoice')).recorded, false);
    await (await view('auditor')).getByText(/Workflow · Invoice checked/).waitFor();
    assert.equal((await api.verify()).ok, true);
  });
