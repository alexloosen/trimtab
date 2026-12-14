import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { buildPairingTool } from './pair-build.ts';

if (process.platform !== 'win32') throw new Error('Build the Windows distribution on Windows.');
const destination = resolve('dist');
mkdirSync(destination, { recursive: true });
const build = mkdtempSync(join(destination, 'trimtab-build-'));
const staging = join(build, 'server');
const archive = join(destination, 'Trimtab-Windows.zip');

function copy(path: string, to = path) {
  cpSync(path, join(staging, to), {
    recursive: true,
    filter: source => !['.env', '.git', 'node_modules', '.bin'].includes(basename(source)) && !lstatSync(source).isSymbolicLink(),
  });
}

try {
  // Start with an empty directory on every build. Never copy installation data or a tenant file.
  for (const directory of ['apps/server', 'packages/core', 'packages/db', 'packages/policy', 'packages/connectors', 'packages/pipeline']) {
    copy(directory + '/package.json');
    copy(directory + '/src');
  }
  for (const path of ['packages/db/migrations', 'policies/default.yaml', 'pipelines/customer-request.yaml', 'agents/roles',
    'apps/console/dist']) copy(path);
  const lock: { packages: Record<string, { dev?: boolean; link?: boolean; optional?: boolean }> } =
    JSON.parse(readFileSync('package-lock.json', 'utf8'));
  for (const [path, dependency] of Object.entries(lock.packages)) {
    if (!path.includes('node_modules/') || dependency.dev || dependency.link) continue;
    if (dependency.optional && !existsSync(path)) continue;
    copy(path);
  }
  copy('distribution/start.ts', 'start.ts');
  copy('distribution/launcher.ts', 'launcher.ts');
  copy('distribution/Trimtab.cmd', 'Trimtab.cmd');
  for (const name of ['lan.ts', 'share.ts', 'Share Trimtab.cmd', 'Configure address.cmd']) copy('distribution/' + name, name);
  const pairing = buildPairingTool(staging);
  const pairingDigest = createHash('sha256').update(readFileSync(pairing)).digest('hex');
  copy('docs/shared-setup.md', 'Read me.md');
  writeFileSync(join(staging, 'package.json'), JSON.stringify({ private: true, type: 'module' }));
  execFileSync('powershell.exe', ['-NonInteractive', '-Command',
    "Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory('server', 'server.zip')"],
  { cwd: build });
  renameSync(join(build, 'server.zip'), archive);
  const desktop = join(destination, basename(pairing));
  renameSync(pairing, desktop);
  writeFileSync(desktop + '.sha256', pairingDigest + '  ' + basename(desktop) + '\n');
  const digest = createHash('sha256').update(readFileSync(archive)).digest('hex');
  writeFileSync(archive + '.sha256', digest + '  ' + basename(archive) + '\n');
  console.log(archive, digest);
} finally {
  rmSync(build, { recursive: true, force: true });
}
