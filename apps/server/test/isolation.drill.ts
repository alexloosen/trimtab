import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { DEFAULT_CONTAINER_SANDBOX, runInContainerSandbox, sandboxContainerName } from '../src/runner/container-sandbox.ts';

const image = process.env.TRIMTAB_DRILL_IMAGE;
if (!image) throw new Error('Set TRIMTAB_DRILL_IMAGE to a local image by digest with node and git installed');
const settings = { ...DEFAULT_CONTAINER_SANDBOX, required: true, network: 'none', image };

const rehearsal = `
  const {execFileSync} = require('node:child_process');
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  assert.notEqual(process.getuid(), 0);
  assert.equal(process.env.OPENAI_API_KEY, undefined);
  const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
  process.chdir(fs.mkdtempSync('/tmp/drill-'));
  git('init','-q','-b','main');
  fs.writeFileSync('sample.test.js', 'require("node:assert/strict").equal(2 + 2, 4)');
  git('add','.');
  git('-c','user.name=Tester','-c','user.email=test@example.invalid','commit','-qm','Initial');
  git('checkout','-qb','agent/test');
  execFileSync('node', ['--test', 'sample.test.js']);
  assert.equal(git('remote'), '');
  console.log(JSON.stringify({draft:true, base:'main', head:git('rev-parse','HEAD')}));
`;

for (const mode of ['draft', 'cancel', 'timeout']) {
  test('offline isolated runner ' + mode, async t => {
    const runId = randomUUID();
    const cwd = await mkdtemp(join(tmpdir(), 'trimtab-sandbox-'));
    t.after(() => rm(cwd, { force: true, recursive: true }));
    const controller = new AbortController();
    const outcome = await runInContainerSandbox({
      command: 'node', args: ['-e', mode === 'draft' ? rehearsal : 'console.log("ready"); setTimeout(() => {}, 15000)'],
      cwd, input: '', env: { OPENAI_API_KEY: 'synthetic', TRIMTAB_RUN_TOKEN: 'synthetic' },
      signal: mode === 'timeout' ? AbortSignal.timeout(2000) : controller.signal,
      onOutput: (_, chunk) => { if (mode === 'cancel' && chunk.includes('ready')) controller.abort(); },
    }, settings, { runId, writable: false });
    assert.ok(outcome.started);
    if (mode === 'draft') {
      assert.equal(outcome.code, 0, outcome.stderr);
      assert.match(outcome.stdout, /"draft":true,"base":"main","head":"[a-f0-9]{40}"/);
    } else assert.notEqual(outcome.code, 0);
    const found = execFileSync('docker', ['ps', '-aq', '--filter', 'name=' + sandboxContainerName(runId)], { encoding: 'utf8' });
    assert.equal(found.trim(), '');
  });
}
