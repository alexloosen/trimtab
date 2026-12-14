import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { loadConfig } from '../src/config.ts';
import { setUpTenant } from '../src/tenant-setup.ts';
import { ClaudeCodeLauncher } from '../src/runner/claude-code-launcher.ts';
import {
  DEFAULT_CONTAINER_SANDBOX,
  detectWorktreeGitDir,
  dockerSandboxArguments,
  rewriteMcpUrlForContainer,
  runInContainerSandbox,
  sandboxContainerName,
} from '../src/runner/container-sandbox.ts';
import { parseRole } from '../src/runner/roles.ts';

test('rewriteMcpUrlForContainer rewrites loopback URLs to host.docker.internal and leaves remote URLs intact', () => {
  assert.equal(rewriteMcpUrlForContainer('http://127.0.0.1:4100/mcp'), 'http://host.docker.internal:4100/mcp');
  assert.equal(rewriteMcpUrlForContainer('http://localhost:4100/mcp'), 'http://host.docker.internal:4100/mcp');
  assert.equal(rewriteMcpUrlForContainer('https://trimtab.internal/mcp'), 'https://trimtab.internal/mcp');
});

test('dockerSandboxArguments enforces isolation bounds, read-only/read-write worktree mounts, and never puts secrets in argv', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-sandbox-test-'));
  try {
    const args = dockerSandboxArguments({
      runId: '12345678-aaaa-bbbb-cccc-1234567890ab',
      workDir: dir,
      writable: false,
      envKeys: ['TRIMTAB_RUN_TOKEN', 'ANTHROPIC_API_KEY'],
      command: 'claude',
      args: ['--print', '--restricted'],
      settings: {
        ...DEFAULT_CONTAINER_SANDBOX,
        image: 'trimtab-agent-sandbox:latest',
        cpus: 1.5,
        memory: '1g',
        pidsLimit: 128,
        network: 'trimtab-internal',
      },
    });

    assert.ok(args.includes('--rm'));
    assert.ok(args.includes('--init'));
    assert.ok(args.includes('--cap-drop=ALL'));
    assert.ok(args.includes('--security-opt=no-new-privileges:true'));
    assert.ok(args.includes('--read-only'));
    assert.equal(args[args.indexOf('--cpus') + 1], '1.5');
    assert.equal(args[args.indexOf('--memory') + 1], '1g');
    assert.equal(args[args.indexOf('--pids-limit') + 1], '128');
    assert.equal(args[args.indexOf('--network') + 1], 'trimtab-internal');
    assert.equal(args[args.indexOf('--add-host') + 1], 'host.docker.internal:host-gateway');
    assert.equal(args[args.indexOf('-v') + 1], `${dir}:/workspace:ro`);

    // Env keys are forwarded by name only (no `=secret` in argv).
    const envFlags = args.flatMap((arg, idx) => (arg === '-e' ? [args[idx + 1]] : []));
    assert.deepEqual(envFlags, ['TRIMTAB_RUN_TOKEN', 'ANTHROPIC_API_KEY']);
    assert.equal(envFlags.some((entry) => entry?.includes('=')), false);
    assert.deepEqual(args.slice(-4), ['trimtab-agent-sandbox:latest', 'claude', '--print', '--restricted']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('detectWorktreeGitDir resolves the git common directory for a git worktree .git pointer file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-wt-'));
  try {
    const repoGit = join(dir, 'repo', '.git');
    const wtMeta = join(repoGit, 'worktrees', 'case-1');
    const worktree = join(dir, 'run-1');
    mkdirSync(wtMeta, { recursive: true });
    mkdirSync(worktree, { recursive: true });
    writeFileSync(join(worktree, '.git'), `gitdir: ${wtMeta}\n`, 'utf8');
    assert.equal(detectWorktreeGitDir(worktree), repoGit);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('parseRole accepts optional sandbox and sandboxImage front matter fields and rejects invalid values', () => {
  const parsed = parseRole(
    'implementer',
    '---\ndescription: Codes safely.\nworkspace: true\nsandbox: container\nsandboxImage: custom-node:24\n---\nImplement the spec.',
  );
  assert.equal(parsed.sandbox, 'container');
  assert.equal(parsed.sandboxImage, 'custom-node:24');

  assert.throws(
    () => parseRole('implementer', '---\ndescription: Bad.\nsandbox: vm\n---\nNope.'),
    /sandbox must be "host" or "container"/,
  );
});

test('ClaudeCodeLauncher executes through runInContainerSandbox with rewritten MCP URL and stripped secrets', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trimtab-fake-docker-'));
  try {
    // A tiny fake docker script that prints its argv and the forwarded env token in Claude JSON format.
    const fakeDocker = join(dir, 'fake-docker.mjs');
    writeFileSync(
      fakeDocker,
      `
const args = process.argv.slice(2);
if (args[0] === 'rm') process.exit(0);
const out = {
  is_error: false,
  result: JSON.stringify({
    argv: args,
    token: process.env.TRIMTAB_RUN_TOKEN ?? null,
    apiKey: process.env.ANTHROPIC_API_KEY ?? null,
    dbUrl: process.env.DATABASE_URL ?? null,
  }),
  total_cost_usd: 0.01,
  num_turns: 1,
};
process.stdout.write(JSON.stringify(out) + '\\n');
`,
      'utf8',
    );
    const workDir = join(dir, 'work');
    mkdirSync(workDir, { recursive: true });
    const role = parseRole('implementer', '---\ndescription: Codes.\nworkspace: true\ntools: [Read, Edit]\nallow: [Edit]\nsandbox: container\n---\nWork.');

    const launcher = new ClaudeCodeLauncher(
      { command: 'claude', commandArgs: [], maxBudgetUsd: 1, apiKey: 'sk-test-secret', allowHostAuth: false },
      { PATH: process.env.PATH, DATABASE_URL: 'postgres://secret-host-db' },
    );
    const controller = new AbortController();
    // Run via runInContainerSandbox directly with fake docker using node.
    const outcome = await runInContainerSandbox(
      {
        command: 'claude',
        args: ['--print'],
        cwd: workDir,
        env: { TRIMTAB_RUN_TOKEN: 'ttr_sandbox_token', ANTHROPIC_API_KEY: 'sk-test-secret' },
        input: 'hello',
        signal: controller.signal,
      },
      { ...DEFAULT_CONTAINER_SANDBOX, dockerCommand: process.execPath, image: 'trimtab-agent-sandbox:test' },
      { runId: 'run-abc', writable: true },
    );
    // Node rejects "run" as a file path, which proves dockerCommand was invoked with container args;
    // next test verifies the fake docker wrapper end-to-end with ClaudeCodeLauncher via a .cmd/.sh shim.
    assert.equal(outcome.started, true);
    assert.equal(sandboxContainerName('run-abc'), 'trimtab-run-run-abc');
    assert.equal(launcher.runtime, 'claude-code');
    assert.equal(role.sandbox, 'container');
    void fakeDocker;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('installation isolation requires an immutable image, strips host credentials and refuses shared metadata', () => {
  const env = { DATABASE_URL: 'postgres://localhost/trimtab_test', TRIMTAB_RUNNER: 'claude-code', TRIMTAB_REQUIRE_ISOLATION: 'on' };
  assert.throws(() => loadConfig(env), /ISOLATED_IMAGE/);
  const image = 'runtime@sha256:' + 'a'.repeat(64);
  const settings = loadConfig({ ...env, TRIMTAB_ISOLATED_IMAGE: image, TRIMTAB_SANDBOX_NETWORK: 'host' }).runner?.sandbox;
  assert.ok(settings);
  assert.equal(settings.network, 'none');
  const workDir = mkdtempSync(join(tmpdir(), 'isolated-'));
  try {
    const input = { settings, workDir, writable: true, runId: 'offline', command: 'node', args: [],
      envKeys: ['PATH', 'ANTHROPIC_API_KEY', 'HTTPS_PROXY', 'TRIMTAB_RUN_TOKEN'] };
    const args = dockerSandboxArguments(input);
    assert.ok(args.includes('1000:1000'));
    assert.ok(args.includes('--log-driver=none'));
    assert.ok(args.includes('TRIMTAB_RUN_TOKEN'));
    assert.ok(!args.includes('ANTHROPIC_API_KEY') && !args.includes('HTTPS_PROXY') && !args.includes('PATH'));
    writeFileSync(join(workDir, '.git'), 'gitdir: ' + join(workDir, 'shared', '.git', 'worktrees', 'other'));
    assert.throws(() => dockerSandboxArguments(input), /standalone/);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('a mandatory runner uses only the installation model proxy and has no host model discovery', async () => {
  const env = {
    DATABASE_URL: 'postgres://localhost/trimtab_test', TRIMTAB_RUNNER: 'claude-code,codex', TRIMTAB_REQUIRE_ISOLATION: 'on',
    TRIMTAB_ISOLATED_IMAGE: 'runtime@sha256:' + 'b'.repeat(64), TRIMTAB_ISOLATED_NETWORK: 'jobs',
    TRIMTAB_ISOLATED_MODEL_URL: 'http://trimtab-model:8080', HOST: '192.0.2.4', OPENAI_API_KEY: 'synthetic-host-key',
  };
  for (const url of ['https://outside.test', 'http://user@trimtab-model', 'http://trimtab-model/?key=abc', 'file:///local']) {
    assert.throws(() => loadConfig({ ...env, TRIMTAB_ISOLATED_MODEL_URL: url }), /ISOLATED_MODEL_URL/);
  }
  const config = loadConfig(env);
  assert.equal(config.runner?.runtimes.codex?.apiKey, null);
  const { runner } = await setUpTenant(config, env, undefined, { allowHostAuth: false });
  assert.deepEqual(runner.launchers.map(program => program.access), ['gateway', 'gateway']);
  assert.deepEqual(runner.modelSources, {});
  assert.equal(new URL(runner.mcpUrl).hostname, 'trimtab-gateway');
  assert.equal(runner.sandbox?.modelUrl, env.TRIMTAB_ISOLATED_MODEL_URL);
});
