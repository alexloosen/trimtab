import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import type { LaunchSpec } from '../src/runner/agent-launcher.ts';
import { agentEnvironment } from '../src/runner/agent-process.ts';
import { ClaudeCodeLauncher, claudeArguments } from '../src/runner/claude-code-launcher.ts';
import { CodexLauncher, codexArguments } from '../src/runner/codex-launcher.ts';
import { GeminiLauncher, geminiSettings } from '../src/runner/gemini-launcher.ts';
import { parseRole } from '../src/runner/roles.ts';
import { testRole as role } from './scripted-launcher.ts';

// The launchers start a stand-in for each agent program (fixtures/fake-agent.ts), which records what it got.
const script = fileURLToPath(new URL('./fixtures/fake-agent.ts', import.meta.url));
let work: string;
let record: string;
let previousSecret: string | undefined;

before(() => {
  work = mkdtempSync(join(tmpdir(), 'trimtab-launchers-'));
  record = join(work, 'record.json');
  // A secret of the server's: no agent process may see it.
  previousSecret = process.env.TRIMTAB_GITHUB_TOKEN;
  process.env.TRIMTAB_GITHUB_TOKEN = 'ghp_server-secret';
});
after(() => {
  if (previousSecret === undefined) delete process.env.TRIMTAB_GITHUB_TOKEN;
  else process.env.TRIMTAB_GITHUB_TOKEN = previousSecret;
  rmSync(work, { recursive: true, force: true });
});

const spec = (extra: Partial<LaunchSpec> = {}): LaunchSpec => ({
  runId: 'r1',
  role: role('clarifier'),
  model: null,
  prompt: 'Trimtab case TT-1: "Quotes" and newlines\nsurvive.',
  mcpUrl: 'http://127.0.0.1:4100/mcp',
  token: 'ttr_secret-run-token',
  workDir: work,
  author: { name: 'clarifier (Trimtab agent)', email: 'clarifier@agents.trimtab.invalid' },
  signal: new AbortController().signal,
  maxBudgetUsd: 1.5,
  ...extra,
});

const program = (mode: string) => ({ command: process.execPath, commandArgs: [script, record, mode], maxBudgetUsd: 2 });

interface Seen {
  args: string[];
  env: Record<string, string>;
  prompt: string;
  settings: Record<string, unknown> | null;
}
const seen = () => JSON.parse(readFileSync(record, 'utf8')) as Seen;

/** What every runtime must keep: the token only in the environment, none of the server's secrets. */
function assertKeepsSecrets(what: Seen) {
  assert.doesNotMatch(what.args.join(' '), /ttr_secret/, 'the token is not on the command line');
  assert.equal(what.env.TRIMTAB_RUN_TOKEN, 'ttr_secret-run-token');
  assert.equal(what.env.TRIMTAB_GITHUB_TOKEN, undefined, "the server's secrets stay with the server");
  assert.equal(what.env.DATABASE_URL, undefined);
  assert.equal(what.env.GIT_AUTHOR_NAME, 'clarifier (Trimtab agent)');
}

test('Claude Code gets a restricted command line, the token only in its environment, and the prompt on stdin', async () => {
  const result = await new ClaudeCodeLauncher(program('claude-ok')).launch(spec({ model: 'sonnet' }));
  assert.deepEqual(result, {
    ok: true,
    result: 'Asked the customer.',
    error: null,
    sessionId: 's-1',
    costUsd: 0.42,
    turns: 4,
    inputTokens: 1200,
    outputTokens: 300,
  });
  const what = seen();
  assert.equal(what.prompt, spec().prompt);
  assert.deepEqual(what.args, claudeArguments(spec({ model: 'sonnet' }), { maxBudgetUsd: 2 }));
  for (const flag of ['--print', '--restricted', '--strict-mcp-config']) assert.ok(what.args.includes(flag), flag);
  assert.equal(what.args[what.args.indexOf('--tools') + 1], '', 'no built-in tools for this role');
  assert.equal(what.args[what.args.indexOf('--model') + 1], 'sonnet', 'the model the run was requested with');
  assert.equal(what.args[what.args.indexOf('--max-budget-usd') + 1], '1.50', "the tighter of the server's limit and the policy's budget");
  assert.deepEqual(what.args.slice(what.args.indexOf('--allowedTools') + 1), ['mcp__trimtab__*']);
  assertKeepsSecrets(what);

  const failed = await new ClaudeCodeLauncher(program('claude-fail')).launch(spec());
  assert.deepEqual([failed.ok, failed.error, failed.turns], [false, 'error_max_budget_usd', 9]);
});

test('Codex runs sandboxed with Trimtab as its only MCP server, and reports tokens, not money', async () => {
  const coder = role('implementer', { workspace: true, tools: ['Read', 'Edit', 'Bash'] });
  const launcher = new CodexLauncher(program('codex-ok'));
  assert.deepEqual([launcher.runtime, launcher.enforcesBudget], ['codex', false]);
  const result = await launcher.launch(spec({ role: coder, model: 'gpt-5-codex' }));
  assert.deepEqual(result, {
    ok: true,
    result: 'Planned the change.',
    error: null,
    sessionId: 't-1',
    costUsd: null,
    turns: 2,
    inputTokens: 1500,
    outputTokens: 300,
  });
  const what = seen();
  assert.deepEqual(what.args, codexArguments(spec({ role: coder, model: 'gpt-5-codex' })));
  assert.equal(what.args[0], 'exec');
  for (const flag of ['--json', '--ignore-user-config', '--ephemeral']) assert.ok(what.args.includes(flag), flag);
  assert.equal(what.args[what.args.indexOf('--sandbox') + 1], 'workspace-write', 'a role that writes code may write its worktree');
  assert.equal(what.args[what.args.indexOf('--model') + 1], 'gpt-5-codex');
  assert.ok(what.args.includes('mcp_servers.trimtab.bearer_token_env_var="TRIMTAB_RUN_TOKEN"'), 'the token is named, not given');
  assert.ok(what.args.includes('approval_policy="never"'));
  assert.equal(what.args.at(-1), '-', 'the prompt comes on stdin');
  assert.ok(what.prompt.startsWith('You are implementer.'), "the role's instructions come first");
  assert.ok(what.prompt.endsWith(spec().prompt));
  assertKeepsSecrets(what);

  const readOnly = codexArguments(spec());
  assert.equal(readOnly[readOnly.indexOf('--sandbox') + 1], 'read-only', 'every other role only reads');

  const failed = await new CodexLauncher(program('codex-fail')).launch(spec());
  assert.deepEqual([failed.ok, failed.error], [false, 'stream disconnected']);
});

test("Gemini CLI gets only the role's tools and Trimtab's MCP server, from settings that never hold the token", async () => {
  const coder = role('implementer', {
    workspace: true,
    tools: ['Read', 'Edit', 'Bash'],
    allow: ['Edit', 'Bash(git commit:*)', 'Bash(git status)'],
  });
  const launcher = new GeminiLauncher(program('gemini-ok'));
  const result = await launcher.launch(spec({ role: coder, model: 'gemini-2.5-pro' }));
  assert.deepEqual(result, {
    ok: true,
    result: 'Reviewed the pull request.',
    error: null,
    sessionId: null,
    costUsd: null,
    turns: null,
    inputTokens: 2000,
    outputTokens: 400,
  });
  const what = seen();
  assert.deepEqual(what.args, ['--output-format', 'json', '--model', 'gemini-2.5-pro']);
  assert.deepEqual(what.settings, geminiSettings(spec({ role: coder })));
  assert.deepEqual(what.settings?.mcpServers, {
    trimtab: { httpUrl: 'http://127.0.0.1:4100/mcp', headers: { Authorization: 'Bearer $TRIMTAB_RUN_TOKEN' }, trust: true },
  });
  assert.deepEqual(what.settings?.tools, {
    core: ['read_file', 'read_many_files', 'list_directory', 'replace', 'run_shell_command(git commit)', 'run_shell_command(git status)'],
    allowed: ['read_file', 'read_many_files', 'list_directory', 'replace', 'run_shell_command(git commit)', 'run_shell_command(git status)'],
  });
  assert.doesNotMatch(JSON.stringify(what.settings), /ttr_secret/);
  assert.ok(!existsSync(what.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH ?? ''), 'the settings are removed after the run');
  assert.ok(!what.env.GEMINI_CLI_SYSTEM_SETTINGS_PATH?.startsWith(work), 'outside the working directory');
  assertKeepsSecrets(what);

  assert.deepEqual((geminiSettings(spec()).tools as { core: string[] }).core, [], 'a role without tools has none');
});

test('a stopped run ends its process, whichever runtime it is', async () => {
  for (const launcher of [new ClaudeCodeLauncher(program('sleep')), new CodexLauncher(program('sleep'))]) {
    rmSync(record, { force: true });
    const controller = new AbortController();
    const sleeping = launcher.launch(spec({ signal: controller.signal }));
    // Abort once the agent is up and has read its prompt.
    while (!existsSync(record)) await new Promise((resolve) => setTimeout(resolve, 20));
    controller.abort('cancelled');
    assert.equal((await sleeping).ok, false, `${launcher.runtime}: an aborted run returns once its process is gone`);
  }
});

test('agent processes inherit only system variables and what their runtime authenticates with', () => {
  const source = { DATABASE_URL: 'x', Path: 'C:\\bin', OPENAI_API_KEY: 'sk-x', ANTHROPIC_API_KEY: 'a' };
  assert.deepEqual(Object.keys(agentEnvironment(spec(), ['OPENAI_API_KEY'], source)).sort(), [
    'GIT_AUTHOR_EMAIL',
    'GIT_AUTHOR_NAME',
    'GIT_COMMITTER_EMAIL',
    'GIT_COMMITTER_NAME',
    'OPENAI_API_KEY',
    'Path',
    'TRIMTAB_RUN_TOKEN',
  ]);
});

test('a role names its runtime; Claude Code if it names none', () => {
  assert.equal(parseRole('planner', '---\ndescription: Plans.\nruntime: gemini\nmodel: gemini-2.5-pro\n---\nPlan.').runtime, 'gemini');
  assert.equal(parseRole('planner', '---\ndescription: Plans.\n---\nPlan.').runtime, 'claude-code');
  assert.throws(() => parseRole('planner', '---\ndescription: Plans.\nruntime: gpt\n---\nPlan.'), /runtime must be one of claude-code, codex, gemini/);
});
