import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';

if (parseInt(process.versions.node) < 24) throw new Error('Install Node.js 24 or later on the server. No npm install is needed.');
// Zip files do not preserve workspace junctions. Keep erasable TypeScript outside node_modules.
mkdirSync('node_modules/@trimtab', { recursive: true });
for (const name of ['core', 'db', 'connectors', 'pipeline', 'policy']) {
  const link = 'node_modules/@trimtab/' + name;
  const source = resolve('packages', name);
  if (!existsSync(link)) symlinkSync(source, link, 'junction');
  if (realpathSync(link) !== realpathSync(source)) throw new Error('Unpack a fresh copy at its permanent location.');
}

if (process.argv.includes('--verify')) {
  const server = './apps/server/src/app.ts';
  await import(server);
  if (!existsSync('apps/console/dist/index.html')) throw new Error('Missing console');
  console.log('Server dependencies and console are present.');
  process.exit(0);
}

const file = 'data/installation.json';
if (!existsSync(file)) {
  const form = createInterface({ input: stdin, output: stdout });
  const hostname = (await form.question('Public DNS name for HTTPS, for example trimtab.example.org (without a path)\n> ')).trim();
  form.close();
  if (!/^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/i.test(hostname)) throw new Error('Enter a DNS hostname.');
  mkdirSync('data', { recursive: true });
  const account = execFileSync('whoami.exe', { encoding: 'utf8' }).trim();
  execFileSync('icacls.exe', ['data', '/inheritance:r', '/grant:r', account + ':(OI)(CI)F', '*S-1-5-18:(OI)(CI)F']);
  const installation = { hostname, password: randomBytes(32).toString('hex'), project: 'trimtab-' + randomBytes(6).toString('hex') };
  writeFileSync(file, JSON.stringify(installation), { flag: 'wx' });
}

const { hostname, password, project } = JSON.parse(readFileSync(file, 'utf8'));
const env = { ...process.env, POSTGRES_PASSWORD: password };
writeFileSync('data/Caddyfile', hostname + ' {\n  reverse_proxy 127.0.0.1:4100\n}\n');
writeFileSync('data/compose.yaml', `services:
  database:
    image: postgres:17-alpine
    restart: unless-stopped
    environment:
      POSTGRES_USER: trimtab
      POSTGRES_DB: trimtab
      POSTGRES_PASSWORD: \${POSTGRES_PASSWORD:?}
    ports: ["127.0.0.1:55432:5432"]
    volumes: ["database:/var/lib/postgresql/data"]
    healthcheck:
      test: ["CMD", "pg_isready", "-U", "trimtab"]
      interval: 3s
      timeout: 3s
      retries: 20
volumes:
  database: {}
`);
execFileSync('docker.exe', ['compose', '-p', project, '-f', 'data/compose.yaml', 'up', '-d', '--wait'], { env, stdio: 'inherit' });
Object.assign(process.env, {
  HOST: '127.0.0.1', PORT: '4100', TRIMTAB_PUBLIC_URL: 'https://' + hostname,
  TRIMTAB_SECURE_COOKIES: 'true', TRIMTAB_PIPELINE: 'off',
  DATABASE_URL: `postgres://trimtab:${password}@127.0.0.1:55432/trimtab`,
});
console.log('Open https://' + hostname + ' after starting the HTTPS proxy. A Caddyfile is ready in data.');
console.log('For first sign-in, read data/setup-code.txt on this server. Keep this process running.');
const entry = './apps/server/src/main.ts';
await import(entry);
