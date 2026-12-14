import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';

export async function availablePort() {
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  const address = socket.address();
  assert.ok(address && typeof address !== 'string');
  socket.close();
  await once(socket, 'close');
  return address.port;
}

export function unpack(folder: string) {
  const archive = resolve('dist/Trimtab-Windows.zip');
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  assert.equal(digest, readFileSync(archive + '.sha256', 'utf8').split(' ')[0]);
  execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::ExtractToDirectory($env:ARCHIVE, $env:TARGET)'],
  { env: { ...process.env, ARCHIVE: archive, TARGET: folder }, windowsHide: true });
  for (const name of ['.env', '.git', 'data', 'apps/console/src', 'node_modules/typescript']) {
    assert.equal(existsSync(join(folder, name)), false, name);
  }
  for (const name of ['Trimtab.cmd', 'launcher.ts', 'start.ts', 'Share Trimtab.cmd', 'share.ts', 'lan.ts', 'Configure address.cmd']) {
    assert.deepEqual(readFileSync(join(folder, name)), readFileSync(join(import.meta.dirname, name)), name);
  }
  const tool = readFileSync(join(folder, 'Pair Trimtab.exe'));
  const desktopDigest = createHash('sha256').update(tool).digest('hex');
  assert.equal(desktopDigest, readFileSync(resolve('dist/Pair Trimtab.exe.sha256'), 'utf8').split(' ')[0]);
  assert.deepEqual(tool, readFileSync(resolve('dist/Pair Trimtab.exe')));
}
