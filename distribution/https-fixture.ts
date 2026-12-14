import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { request } from 'node:https';
import { lanCertificate, lanServer } from './lan.ts';

const hostname = '127.0.0.1';

// Exercise the shipping LAN listener on loopback. Only this test browser accepts the temporary key.
export async function httpsFixture(serverPort: number, keyFile: string) {
  const { pfx, cert, code } = lanCertificate(hostname, keyFile);
  const ca = cert.toString();
  const pin = createHash('sha256').update(cert.publicKey.export({ type: 'spki', format: 'der' })).digest('base64');
  const proxy = lanServer({ name: 'Test loopback', address: hostname, netmask: '255.0.0.0' }, pfx, serverPort);
  proxy.listen(0, hostname);
  await once(proxy, 'listening');
  const address = proxy.address();
  assert.ok(address && typeof address !== 'string');
  const { port } = address;
  const origin = `https://${hostname}:${port}`;

  function client(headers: Record<string, string>) {
    return async function api<T>(method: 'GET' | 'POST' | 'PUT', path: string, data?: object, expected = 200): Promise<T> {
      const body = data && JSON.stringify(data);
      const req = request({
        host: hostname, port, ca, servername: '', method, path: '/api' + path,
        headers: { host: `${hostname}:${port}`, ...headers, ...(body && { 'content-type': 'application/json' }) },
        signal: AbortSignal.timeout(5000),
      });
      const response = once(req, 'response');
      req.end(body);
      const [res] = await response;
      let text = '';
      for await (const chunk of res) text += chunk;
      assert.equal(res.statusCode, expected, `${method} ${path} returned ${res.statusCode}`);
      return JSON.parse(text);
    };
  }

  return {
    origin, client,
    chromeArgs: ['--no-proxy-server', `--ignore-certificate-errors-spki-list=${pin}`],
    async verifyDesktop(tool: string) {
      const child = spawn(tool, ['--check', String(port)], { windowsHide: true, timeout: 20_000 });
      const closed = once(child, 'close');
      let output = '';
      child.stdout.on('data', chunk => { output += chunk; });
      child.stderr.on('data', chunk => { output += chunk; });
      child.stdin.end(hostname + ' ' + code + '\n');
      const [exit] = await closed;
      assert.equal(exit, 0, output);
      assert.ok(output.includes('Verified ' + origin));
    },
    close() {
      proxy.close();
      proxy.closeAllConnections();
    },
  };
}
