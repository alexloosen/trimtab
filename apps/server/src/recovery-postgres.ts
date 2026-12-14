import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createWriteStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { ConflictError, ValidationError } from '@trimtab/core';
import type { BackupSnapshot } from '@trimtab/db';

const execute = promisify(execFile);
const TEST_DATABASE = 'trimtab_recovery_test';

/** Pin every command to the same local daemon. Never forward the installation's credentials. */
async function localDocker() {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|Path|TEMP|TMP|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|PROGRAMDATA|ProgramFiles|DOCKER_CONTEXT|DOCKER_CONFIG|XDG_RUNTIME_DIR)$/i.test(key)));
  const host = process.env.DOCKER_HOST || (await execute('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'],
    { env, windowsHide: true })).stdout.trim();
  if (!/^npipe:\/\/\/\/\.\/pipe\//i.test(host) && !host.startsWith('unix:///')) {
    throw new ValidationError('Recovery requires a local Docker socket or named pipe.');
  }
  delete env.DOCKER_CONTEXT;
  const run = async (args: string[], extra: NodeJS.ProcessEnv = {}) => {
    const result = await execute('docker', ['--host', host, ...args], { windowsHide: true, env: { ...env, ...extra }, timeout: 60_000 });
    return result.stdout.trim();
  };
  // Keep binary archives out of the shell and out of memory. pg_restore errors can include row data.
  const transfer = async (args: string[], file: string | FileHandle) => {
    const child = spawn('docker', ['--host', host, ...args], { env, windowsHide: true });
    child.stderr.resume();
    const closed = once(child, 'close');
    let copy: Promise<void>;
    if (typeof file === 'string') {
      child.stdin.end();
      copy = pipeline(child.stdout, createWriteStream(file, { flags: 'wx', mode: 0o600 }));
    } else {
      child.stdout.resume();
      copy = pipeline(file.createReadStream({ start: 0, autoClose: false }), child.stdin);
    }
    try {
      const [[code]] = await Promise.all([closed, copy]);
      if (code !== 0) throw new ConflictError(`Postgres archive transfer failed (Docker exit ${code}). Check the container and database role.`);
    } catch (error) {
      child.kill();
      throw error;
    }
  };
  return { run, transfer };
}

export async function dumpPostgres(container: string, databaseUrl: string, source: BackupSnapshot, file: string): Promise<void> {
  const url = new URL(databaseUrl);
  if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || !/^[a-z0-9][a-z0-9_.-]*$/i.test(container)
    || !/^[a-z0-9_-]+$/i.test(source.database) || !/^[a-z0-9_-]+$/i.test(source.role)) {
    throw new ValidationError('Backup requires local Postgres and simple container, database and role names.');
  }
  const docker = await localDocker();
  const ports = await docker.run(['port', container, '5432/tcp']);
  if (!ports.split(/\r?\n/).some(line => line.endsWith(':' + (url.port || '5432')))) {
    throw new ConflictError('The Postgres container does not publish the DATABASE_URL port.');
  }
  await docker.transfer(['exec', container, 'pg_dump', '--format=custom', '--no-password',
    '--username=' + source.role, '--dbname=' + source.database, '--snapshot=' + source.snapshot], file);
}

interface DisposablePostgres {
  databaseUrl: string;
  container: string;
}

/** An archive can only be loaded into the empty database this call just created. */
export async function withRecoveryDatabase<T>(work: (db: DisposablePostgres) => Promise<T>, archive?: FileHandle): Promise<T> {
  const docker = await localDocker();
  const password = randomBytes(32).toString('hex');
  const container = await docker.run(['run', '--pull=never', '--detach', '--rm', '--publish', '127.0.0.1::5432',
    '--env', 'POSTGRES_USER=trimtab', '--env', 'POSTGRES_DB=' + TEST_DATABASE, '--env', 'POSTGRES_PASSWORD',
    'postgres:17-alpine'], { POSTGRES_PASSWORD: password });
  if (!/^[a-f0-9]{64}$/.test(container)) throw new Error('Docker did not return a container ID.');
  try {
    const port = /^127\.0\.0\.1:(\d+)$/.exec(await docker.run(['port', container, '5432/tcp']))?.[1];
    if (!port) throw new Error('Expected a loopback port for the disposable database.');
    // The image starts a socket-only server during init. Wait for the final TCP listener.
    for (let attempt = 0; ; attempt++) {
      try {
        await docker.run(['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'trimtab', '-d', TEST_DATABASE]);
        break;
      } catch (error) {
        if (attempt >= 60) throw error;
        await delay(500);
      }
    }
    if (archive) {
      await docker.transfer(['exec', '-i', container, 'pg_restore', '--no-password', '--single-transaction',
        '--exit-on-error', '--no-owner', '--no-privileges', '--username=trimtab', '--dbname=' + TEST_DATABASE], archive);
    }
    return await work({ container, databaseUrl: `postgres://trimtab:${password}@127.0.0.1:${port}/${TEST_DATABASE}` });
  } finally {
    await docker.run(['rm', '-f', container]);
  }
}
