import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { consoleBuildWarning } from '../src/console-build.ts';
import { envFilesOf, environmentWithoutEnvFiles, supervise } from '../src/supervisor.ts';

const dir = mkdtempSync(join(tmpdir(), 'trimtab-supervisor-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const FIXTURE = fileURLToPath(new URL('./fixtures/restarting-server.ts', import.meta.url));

test('the env files Node was started with are found in its arguments, in each spelling', () => {
  assert.deepEqual(envFilesOf(['--env-file=.env', '--watch', '--env-file-if-exists', 'local.env', '--env-file']), ['.env', 'local.env']);
});

test("a restarted server reads the env file again: the file's values are dropped, other variables stay", () => {
  const env = { FROM_FILE: 'old', SET_BY_SERVICE: 'kept', OVERRIDDEN: 'by the service' };
  const file = 'FROM_FILE=old\nOVERRIDDEN=in the file\n';
  assert.deepEqual(environmentWithoutEnvFiles(env, ['--env-file=.env'], () => file), { SET_BY_SERVICE: 'kept', OVERRIDDEN: 'by the service' });
  assert.deepEqual(environmentWithoutEnvFiles(env, ['--env-file-if-exists=.env'], () => null), env, 'a missing file changes nothing');
});

test('the supervisor starts the server again when it asks for a restart, with a fresh env file, and ends with its exit code', async () => {
  const log = join(dir, 'starts.jsonl');
  const envFile = join(dir, 'server.env');
  writeFileSync(envFile, 'FIXTURE_FROM_FILE=first\n');
  const lines: string[] = [];
  // Without the test runner's own variable, which would make the child report to it; with the
  // file's value as if Node had read it into the supervisor's environment.
  const outside = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== 'NODE_TEST_CONTEXT'));
  const env = { ...outside, FIXTURE_LOG: log, FIXTURE_ENV_FILE: envFile, FIXTURE_EXIT_CODE: '3', FIXTURE_FROM_FILE: 'first' };
  const code = await supervise(FIXTURE, { execArgv: [`--env-file=${envFile}`], env, log: (line) => lines.push(line) });
  const starts = readFileSync(log, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { supervised: string | null; fromFile: string | null });
  assert.equal(starts.length, 2);
  assert.ok(starts.every((start) => start.supervised === '1'));
  assert.deepEqual(
    starts.map((start) => start.fromFile),
    ['first', 'second'],
    'the second start read the edited file',
  );
  assert.equal(code, 3, 'any other exit ends the supervisor with the same code');
  assert.deepEqual(lines, ['Restarting the server']);
});

test('the log warns when the console is missing or older than its sources, and not when it is current', async () => {
  const app = join(dir, 'console');
  const dist = join(app, 'dist');
  const { mkdirSync, utimesSync } = await import('node:fs');
  mkdirSync(join(app, 'src'), { recursive: true });
  writeFileSync(join(app, 'src', 'App.tsx'), '');
  assert.match((await consoleBuildWarning(dist)) ?? '', /not built/);
  mkdirSync(dist);
  writeFileSync(join(dist, 'index.html'), '');
  utimesSync(join(app, 'src', 'App.tsx'), new Date(), new Date(Date.now() + 60_000));
  assert.match((await consoleBuildWarning(dist)) ?? '', /built before its sources last changed/);
  utimesSync(join(app, 'src', 'App.tsx'), new Date(), new Date(Date.now() - 60_000));
  assert.equal(await consoleBuildWarning(dist), null);
  assert.equal(await consoleBuildWarning(join(dir, 'elsewhere', 'dist')), null, 'a console built elsewhere has no sources to compare with');
});
