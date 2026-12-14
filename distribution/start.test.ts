import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { accessAddress, checkDocker, checkServerPort } from './launcher.ts';

function packageFolder(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'trimtab-service-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, 'installation');
  const cwd = join(root, 'task');
  mkdirSync(cwd);
  mkdirSync(folder);
  for (const name of ['start.ts', 'launcher.ts']) copyFileSync(join(import.meta.dirname, name), join(folder, name));
  function runWithInput(input: string, ...args: string[]) {
    return spawnSync(process.execPath, [join(folder, 'start.ts'), ...args], {
      cwd, input, encoding: 'utf8', windowsHide: true, timeout: 5000,
      env: { SystemRoot: process.env.SystemRoot, PATH: cwd },
    });
  }
  return { folder, cwd, runWithInput, run: (...args: string[]) => runWithInput('', ...args) };
}

test('a server starts locally by default and existing HTTPS installations keep their address', () => {
  assert.equal(accessAddress(null, 4100), 'http://127.0.0.1:4100');
  assert.equal(accessAddress('server.home.arpa', 4100), 'https://server.home.arpa');
  assert.equal(accessAddress('app.example.org', 4100), 'https://app.example.org');
});

test('a second server stops before provisioning a second database on a busy port', async t => {
  const first = createServer().listen(0, '127.0.0.1');
  t.after(() => first.close());
  await once(first, 'listening');
  const address = first.address();
  assert.ok(address && typeof address !== 'string');
  await assert.rejects(checkServerPort(address.port), /already running/);
});

test('an operator can recover a pending hostname without creating another database or printing its password', t => {
  const { folder, runWithInput } = packageFolder(t);
  mkdirSync(join(folder, 'data'));
  const path = join(folder, 'data/setup-pending.json');
  const saved = { hostname: 'server.home.arpa', project: 'trimtab-123456abcdef', password: 'a'.repeat(64) };
  writeFileSync(path, JSON.stringify(saved));
  const invalid = runWithInput('http://bad.example.org/path\n', '--configure');
  assert.equal(invalid.status, 1);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), saved);
  const local = runWithInput('local\n', '--configure');
  assert.equal(local.status, 0, local.stderr);
  assert.doesNotMatch(local.stdout + local.stderr, /aaaaaaa/);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { ...saved, hostname: null });
  const https = runWithInput('https://app.example.org/\n', '--configure');
  assert.equal(https.status, 0, https.stderr);
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { ...saved, hostname: 'app.example.org' });
});

test('a stopped engine, Windows containers and missing Compose each have a different remedy', () => {
  const unavailable = () => { throw new Error('dockerDesktopLinuxEngine pipe was not found'); };
  assert.throws(() => checkDocker(unavailable), /Start Docker Desktop/);
  assert.throws(() => checkDocker(() => 'windows'), /Switch Docker Desktop to Linux/);
  assert.throws(() => checkDocker(args => args[0] === 'info' ? 'linux' : unavailable()), /Docker Compose is unavailable/);
  assert.doesNotThrow(() => checkDocker(args => args[0] === 'info' ? 'linux\n' : '5.6.1'));
});

test('a fresh server checks Docker before asking for a hostname or creating a database project', t => {
  const { folder, run } = packageFolder(t);
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Docker Desktop/);
  assert.match(result.stdout + result.stderr, /browser/i);
  assert.doesNotMatch(result.stdout + result.stderr, /Public DNS name|node:internal|at launch\(/);
  assert.deepEqual(readdirSync(folder).sort(), ['launcher.ts', 'start.ts']);
});

test('an interrupted server setup with unavailable Docker keeps the original project and gives a safe retry', t => {
  const { folder, run } = packageFolder(t);
  mkdirSync(join(folder, 'data'));
  const saved = { hostname: 'server.home.arpa', project: 'trimtab-123456abcdef', password: 'a'.repeat(64) };
  writeFileSync(join(folder, 'data/setup-pending.json'), JSON.stringify(saved));
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Docker Desktop/);
  assert.match(result.stderr, /same folder/i);
  assert.doesNotMatch(result.stdout + result.stderr, /Public DNS name|node:internal|aaaaaaa/);
  assert.deepEqual(readdirSync(join(folder, 'data')), ['setup-pending.json']);
  assert.deepEqual(JSON.parse(readFileSync(join(folder, 'data/setup-pending.json'), 'utf8')), saved);
});

test('a scheduled launch never writes to the task directory or prompts for a new installation', t => {
  const { cwd, folder, run } = packageFolder(t);
  const result = run('--service');
  assert.deepEqual(readdirSync(cwd), []);
  assert.equal(existsSync(join(folder, 'data')), false);
  assert.doesNotMatch(result.stdout, /Public DNS name/);
  assert.match(result.stderr, /installation.json/);
  assert.equal(result.status, 1);
});

test('a misspelled service option cannot fall back to interactive setup', t => {
  const { run } = packageFolder(t);
  const result = run('--servce');
  assert.match(result.stderr, /Usage/);
  assert.equal(result.status, 1);
});

test('interactive setup refuses a partial restore with no installation file', t => {
  const { folder, run } = packageFolder(t);
  mkdirSync(join(folder, 'data'));
  writeFileSync(join(folder, 'data/secret.key'), 'existing');
  const result = run();
  assert.match(result.stderr, /installation.json/);
  assert.doesNotMatch(result.stdout, /Public DNS name/);
  assert.equal(result.status, 1);
});

test('a damaged installation file stops startup without exposing part of the credential', t => {
  const { folder, run } = packageFolder(t);
  mkdirSync(join(folder, 'data'));
  writeFileSync(join(folder, 'data/installation.json'), '{"password":"private-fragment" broken');
  const result = run('--service');
  assert.doesNotMatch(result.stderr + result.stdout, /private-fragment/);
  assert.match(result.stderr, /installation.json/);
  assert.equal(result.status, 1);
});

test('a saved project name or hostname cannot change the generated configuration', t => {
  const { folder, run } = packageFolder(t);
  mkdirSync(join(folder, 'data'));
  const saved = { hostname: 'trimtab.example.org', project: 'trimtab-123456abcdef', password: 'a'.repeat(64) };
  for (const change of [{ hostname: 'bad.example.org\nother' }, { project: 'another-project' }, { password: 'wrong' }]) {
    writeFileSync(join(folder, 'data/installation.json'), JSON.stringify({ ...saved, ...change }));
    const result = run('--service');
    assert.match(result.stderr, /Invalid data\/installation.json/);
    assert.equal(result.status, 1);
    assert.deepEqual(readdirSync(join(folder, 'data')), ['installation.json']);
  }
});

test('a saved installation never silently replaces its missing settings key', t => {
  const { folder, run } = packageFolder(t);
  mkdirSync(join(folder, 'data'));
  writeFileSync(join(folder, 'data/installation.json'), JSON.stringify({
    hostname: 'trimtab.example.org', project: 'trimtab-123456abcdef', password: 'a'.repeat(64),
  }));
  for (const result of [run('--service'), run()]) {
    assert.match(result.stderr, /secret.key/);
    assert.equal(result.status, 1);
  }
  assert.deepEqual(readdirSync(join(folder, 'data')), ['installation.json']);
});

test('a scheduled task cannot finish an interrupted first installation', t => {
  const { folder, run } = packageFolder(t);
  mkdirSync(join(folder, 'data'));
  writeFileSync(join(folder, 'data/setup-pending.json'), '{}');
  const result = run('--service');
  assert.match(result.stderr, /Trimtab.cmd/);
  assert.equal(result.status, 1);
  assert.deepEqual(readdirSync(join(folder, 'data')), ['setup-pending.json']);
});
