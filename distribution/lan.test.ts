import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { request } from 'node:https';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import { assertRunning, lanCertificate, lanServer, privateAddress, sameNetwork } from './lan.ts';
import { buildPairingTool } from './pair-build.ts';

const adapter = { name: 'Test loopback', address: '127.0.0.1', netmask: '255.0.0.0' };

test('LAN sharing admits only private addresses on the selected network', () => {
  for (const address of ['0.0.0.0', '127.0.0.1', '172.32.0.1', '203.0.113.1', '::', '192.168.3.257', 'host.example']) {
    assert.equal(privateAddress(address), false);
  }
  for (const address of ['10.0.0.1', '192.168.0.1', '172.16.0.1', '172.31.0.1']) assert.ok(privateAddress(address));
  const office = { name: 'Ethernet', address: '192.168.8.8', netmask: '255.255.255.128' };
  assert.ok(sameNetwork(office, '192.168.8.25'));
  assert.ok(!sameNetwork(office, '192.168.8.130'));
  assert.ok(!sameNetwork(office, '192.168.9.7'));
  assert.ok(!sameNetwork(office, '8.8.8.8'));
  assert.ok(!sameNetwork({ ...office, netmask: '0.0.0.0' }, '192.168.8.25'));
});

async function listen(t: TestContext, server: ReturnType<typeof createServer>) {
  server.listen(0, adapter.address);
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

test('sharing requires an existing initialized server and respects the identity gateway', async t => {
  let state: object = { needed: true };
  const port = await listen(t, createServer((_req, reply) => reply.end(JSON.stringify(state))));
  await assert.rejects(assertRunning(port), /first administrator/);
  state = { needed: false, gateway: true };
  await assert.rejects(assertRunning(port), /gateway/);
  state = { ok: true };
  await assert.rejects(assertRunning(port), /verify/);
  state = { needed: false };
  await assertRunning(port);
});

test('the Windows client verifies the actual LAN leaf, rejects a bad code and forwards only to the local app',
  { skip: process.platform !== 'win32', timeout: 60_000 }, async t => {
    const folder = mkdtempSync(join(tmpdir(), 'trimtab-pair-'));
    t.after(() => rmSync(folder, { recursive: true, force: true, maxRetries: 4 }));
    const key = join(folder, 'test.bin');
    const leaf = lanCertificate(adapter.address, key);
    assert.equal(leaf.cert.ca, false);
    assert.equal(readFileSync(key).includes(leaf.pfx), false);
    assert.equal(lanCertificate(adapter.address, key).code, leaf.code);
    assert.throws(() => lanCertificate('192.168.1.1', key), /expired or changed/);
    const backend = createServer((req, res) => {
      assert.equal(req.headers['x-trimtab-identity'], undefined);
      assert.equal(req.headers['x-forwarded-for'], undefined);
      res.setHeader('Set-Cookie', 'session=synthetic; HttpOnly; SameSite=Strict');
      req.pipe(res);
    });
    const port = await listen(t, lanServer(adapter, leaf.pfx, await listen(t, backend)));
    const tool = buildPairingTool(folder);
    async function check(input: string) {
      const child = spawn(tool, ['--check', String(port)], { windowsHide: true });
      const closed = once(child, 'close');
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      child.stdin.end(input + '\n');
      const [exit] = await closed;
      return { output, exit };
    }
    const good = await check(adapter.address + ' ' + leaf.code);
    assert.equal(good.exit, 0, good.output);
    assert.match(good.output, /Verified https:/);
    const wrong = await check(adapter.address + ' ' + '0'.repeat(32));
    assert.equal(wrong.exit, 1);
    assert.match(wrong.output, /No trust was added/);
    assert.equal((await check('8.8.8.8 ' + leaf.code)).exit, 1);
    async function send(host: string) {
      const req = request({ host: adapter.address, servername: '', port, path: '/api/example', method: 'POST', ca: leaf.cert.toString(),
        headers: { host, 'x-trimtab-identity': 'untrusted', 'x-forwarded-for': 'untrusted' }, signal: AbortSignal.timeout(5000) });
      const response = once(req, 'response');
      req.end('synthetic');
      const [res] = await response;
      let body = '';
      for await (const chunk of res) body += chunk;
      return { status: res.statusCode, cookie: res.headers['set-cookie'], body };
    }
    assert.equal((await send('another.example.org')).status, 403);
    const ok = await send(adapter.address + ':' + port);
    assert.equal(ok.body, 'synthetic');
    assert.match(ok.cookie[0], /; Secure$/);
  });
