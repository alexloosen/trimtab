import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:net';
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stdin, stdout } from 'node:process';
import { createInterface } from 'node:readline/promises';

const installed = 'data/installation.json';
const pending = 'data/setup-pending.json';
const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;

interface Installation {
  /** Existing installations have the name of their HTTPS proxy. New ones start on loopback. */
  hostname: string | null;
  password: string;
  project: string;
}

function readInstallation(file: string): Installation {
  let saved: Partial<Installation> | null;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    // JSON syntax errors can include the surrounding database password.
    throw new Error(`Cannot read ${file}. Check the service account and restore the installation file from backup.`);
  }
  const { hostname, password, project } = saved ?? {};
  if ((hostname !== null && (typeof hostname !== 'string' || hostname.length > 253 || !dnsName.test(hostname)))
    || typeof password !== 'string' || !/^[a-f0-9]{64}$/.test(password)
    || typeof project !== 'string' || !/^trimtab-[a-f0-9]{12}$/.test(project)) {
    throw new Error(`Invalid ${file}. Restore the installation file from backup.`);
  }
  return { hostname, password, project };
}

export function accessAddress(hostname: string | null, port: number): string {
  return hostname === null ? 'http://127.0.0.1:' + port : 'https://' + hostname;
}

async function configureAddress(file: string, saved: Installation, port: number) {
  console.log('Current address ' + accessAddress(saved.hostname, port));
  console.log('This changes the links Trimtab generates. It does not start a proxy or open a network port.');
  const form = createInterface({ input: stdin, output: stdout });
  let answer: string;
  try {
    answer = (await form.question('Type local for this computer only, or enter your existing HTTPS address (for example https://trimtab.example.org).\n> ')).trim();
  } finally {
    form.close();
  }
  const hostname = answer.toLowerCase() === 'local' ? null : answer.replace(/^https:\/\//i, '').replace(/\/$/, '');
  if (hostname !== null && (!dnsName.test(hostname) || hostname.length > 253)) {
    throw new Error('Enter local or a valid HTTPS hostname without a port, path or credentials. Nothing changed.');
  }
  const next = file + '.' + randomBytes(6).toString('hex') + '.tmp';
  writeFileSync(next, JSON.stringify({ ...saved, hostname }), { flag: 'wx' });
  renameSync(next, file);
  console.log('Saved ' + accessAddress(hostname, port) + '. Restart Trimtab.cmd in this folder to apply it.');
}

function install(): Installation {
  mkdirSync('data', { recursive: true });
  const account = execFileSync('whoami.exe', { encoding: 'utf8' }).trim();
  execFileSync('icacls.exe', ['data', '/inheritance:r', '/grant:r', account + ':(OI)(CI)F', '*S-1-5-18:(OI)(CI)F']);
  const installation = { hostname: null, password: randomBytes(32).toString('hex'), project: 'trimtab-' + randomBytes(6).toString('hex') };
  // An interrupted image pull can resume with the same project and credentials.
  writeFileSync(pending, JSON.stringify(installation), { flag: 'wx' });
  return installation;
}

function installationFile(service: boolean): string | null {
  if (existsSync(installed)) return installed;
  if (existsSync(pending)) {
    if (service) throw new Error('First setup is incomplete. Run Trimtab.cmd to finish it.');
    return pending;
  }
  if (service || (existsSync('data') && readdirSync('data').length > 0)) {
    throw new Error(`Missing ${installed}. Restore the installation or run Trimtab.cmd in a fresh folder for first setup.`);
  }
  return null;
}

function linkWorkspaces() {
  // Zip files do not preserve workspace junctions. Keep erasable TypeScript outside node_modules.
  mkdirSync('node_modules/@trimtab', { recursive: true });
  for (const name of ['core', 'db', 'connectors', 'pipeline', 'policy']) {
    const link = 'node_modules/@trimtab/' + name;
    const source = resolve('packages', name);
    if (!existsSync(link)) symlinkSync(source, link, 'junction');
    if (realpathSync(link) !== realpathSync(source)) throw new Error('Unpack a fresh copy at its permanent location.');
  }
}

interface Endpoints {
  serverPort: number;
  postgresPort: number;
  database: 'trimtab' | 'trimtab_test';
}

const defaults: Endpoints = { serverPort: 4100, postgresPort: 55432, database: 'trimtab' };

const retry = 'Run Trimtab.cmd again in the same folder. Keep the data folder in place.';

/** Avoid provisioning a second database before finding out the console port is taken. */
export async function checkServerPort(port: number) {
  await new Promise<void>((resolve, reject) => {
    const probe = createServer();
    probe.once('error', () => reject(new Error('Cannot open local port ' + port +
      '. Check whether Trimtab is already running on this server. Do not start a second installation.')));
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve()));
  });
}

/** Ask the engine directly. A working Docker CLI does not mean the Linux engine is running. */
export function checkDocker(run: (args: string[]) => string) {
  let engine: string;
  try {
    engine = run(['info', '--format', '{{.OSType}}']).trim();
  } catch (error) {
    const missing = (error as NodeJS.ErrnoException).code === 'ENOENT';
    const explanation = missing
      ? 'Install Docker Desktop with Linux containers on this server, then reopen the terminal.'
      : 'Cannot reach the Docker engine on this server. Start Docker Desktop and wait for the Linux engine to be running. ' +
        'If it is already running, check Docker access for this Windows account and the selected Docker context.';
    throw new Error(explanation + '\n' + retry, { cause: error });
  }
  if (engine !== 'linux') throw new Error('Switch Docker Desktop to Linux containers and wait for it to start.\n' + retry);
  try {
    run(['compose', 'version', '--short']);
  } catch {
    throw new Error('Docker is running but Docker Compose is unavailable. Check the Docker Desktop installation.\n' + retry);
  }
}

function dockerInfo(args: string[]) {
  return execFileSync('docker.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 15_000, stdio: ['ignore', 'pipe', 'pipe'] });
}

function startDatabase(installation: Installation, endpoints: Endpoints, resume: boolean) {
  const { project, password } = installation;
  const { postgresPort, database } = endpoints;
  // Compose otherwise creates an empty database when Docker is pointed at the wrong engine.
  const volume = resume ? `{ external: true, name: ${project}_database }` : '{}';
  writeFileSync('data/compose.yaml', `services:
  database:
    image: postgres:17-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: trimtab
      POSTGRES_DB: ${database}
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?}
    ports: ["127.0.0.1:${postgresPort}:5432"]
    volumes: ["database:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "trimtab", "-d", "${database}"]
      interval: 3s
      timeout: 3s
      retries: 20
volumes:
  database: ${volume}
`);
  try {
    execFileSync('docker.exe', ['compose', '-p', project, '-f', 'data/compose.yaml', 'up', '-d', '--no-recreate', '--wait'],
      { env: { ...process.env, POSTGRES_PASSWORD: password }, stdio: 'inherit' });
  } catch {
    throw new Error('Docker could not start the Trimtab database. Check the Docker message above, the image download and local port ' +
      postgresPort + '. ' + (resume ? 'If a volume is missing, restore the original Docker volume before restarting.' : retry));
  }
}

export async function launch(args: string[], endpoints: Endpoints = defaults) {
  if (parseInt(process.versions.node) < 24) throw new Error('Install Node.js 24 or later on the server. No npm install is needed.');
  if (args.length > 1 || (args.length === 1 && !['--verify', '--service', '--configure'].includes(args[0] ?? ''))) {
    throw new Error('Usage: node start.ts [--verify | --service | --configure]');
  }
  // Task Scheduler may start the process in the Windows system directory.
  process.chdir(import.meta.dirname);
  if (args[0] === '--verify') {
    linkWorkspaces();
    const server = './apps/server/src/app.ts';
    await import(server);
    if (!existsSync('apps/console/dist/index.html')) throw new Error('Missing console');
    console.log('Server dependencies and console are present.');
    return;
  }

  const service = args[0] === '--service';
  const file = installationFile(service);
  const saved = file ? readInstallation(file) : null;
  if (args[0] === '--configure') {
    if (!file || !saved) throw new Error('Run Trimtab.cmd on the server first. There is no saved installation here.');
    return configureAddress(file, saved, endpoints.serverPort);
  }
  const resume = file === installed;
  const keyFile = process.env.TRIMTAB_SECRET_KEY_FILE ?? 'data/secret.key';
  if (resume && !process.env.TRIMTAB_SECRET_KEY && !existsSync(keyFile)) {
    throw new Error(`Missing ${keyFile}. Restore the settings key before starting the service.`);
  }

  if (!service) console.log('Server setup. To use an existing server from another PC, open its shared link in a browser.');
  checkDocker(dockerInfo);
  await checkServerPort(endpoints.serverPort);
  linkWorkspaces();
  const installation = saved ?? install();
  const { hostname, password } = installation;
  const { serverPort, postgresPort, database } = endpoints;
  if (hostname) writeFileSync('data/Caddyfile', `${hostname} {\n  reverse_proxy 127.0.0.1:${serverPort}\n}\n`);
  startDatabase(installation, endpoints, resume);
  if (!resume) {
    const module = './apps/server/src/settings/secret-box.ts';
    const { SecretBox }: typeof import('../apps/server/src/settings/secret-box.ts') = await import(module);
    const { created } = await SecretBox.load(process.env.TRIMTAB_SECRET_KEY, keyFile);
    if (created) console.log(`Back up ${keyFile} separately. Restoring encrypted settings requires this key.`);
    renameSync(pending, installed);
  }
  Object.assign(process.env, {
    HOST: '127.0.0.1', PORT: String(serverPort), TRIMTAB_PUBLIC_URL: accessAddress(hostname, serverPort),
    TRIMTAB_SECURE_COOKIES: 'true', TRIMTAB_PIPELINE: 'off', TRIMTAB_REQUIRE_SETTINGS_KEY: 'on',
    DATABASE_URL: `postgres://trimtab:${password}@127.0.0.1:${postgresPort}/${database}`,
  });
  console.log('On this server, open ' + accessAddress(null, serverPort) + ' after startup.');
  if (hostname) console.log('For other computers, use https://' + hostname + ' through your configured HTTPS proxy.');
  else console.log('This address works only on this computer. See Read me.md to connect another computer.');
  if (!service) console.log('For first sign-in, read data/setup-code.txt on this server. Keep this process running.');
  const entry = './apps/server/src/main.ts';
  await import(entry);
}
