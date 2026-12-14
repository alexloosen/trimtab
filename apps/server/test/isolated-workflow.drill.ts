import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, test } from 'node:test';
import { defaultCatalog, GithubConnector, GitWorkspace } from '@trimtab/connectors';
import { syncPullRequestHead } from '@trimtab/db';
import { parsePolicy } from '@trimtab/policy';
import type { AppOptions } from '../src/app.ts';
import { CodexLauncher } from '../src/runner/codex-launcher.ts';
import { DEFAULT_CONTAINER_SANDBOX, isolationIssues, sandboxContainerName } from '../src/runner/container-sandbox.ts';
import { DEFAULT_RUNNER_OPTIONS, type Services } from '../src/services/index.ts';
import { FAKE_GITHUB_TOKEN, FakeGithub } from './fake-github.ts';
import { apiClient, fixedPolicy, TEST_SETUP, useTestApp } from './helpers.ts';
import { testRole } from './scripted-launcher.ts';

const image = process.env.TRIMTAB_DRILL_IMAGE;
if (!image || !/@sha256:[0-9a-f]{64}$/.test(image)) throw new Error('Set TRIMTAB_DRILL_IMAGE to a pinned local image with Node and Git');

// Only an internal bridge. The fixture relays MCP over anonymous pipes to the real Fastify
// handler. No published ports, credential files, Docker logs, host aliases or external requests.
const gateway = String.raw`
  const pending = new Map();
  let next = 0;
  require('node:readline').createInterface({input:process.stdin}).on('line', line => {
    const {id,status,body} = JSON.parse(line);
    pending.get(id).writeHead(status, {'content-type':'application/json'}).end(body);
    pending.delete(id);
  });
  require('node:http').createServer(async (req,res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    if (req.headers.host === 'trimtab-model:4100' && req.url === '/model' && !req.headers.authorization && body === 'synthetic') {
      return res.end('synthetic reply');
    }
    if (req.headers.host !== 'trimtab-gateway:4100' || req.url !== '/mcp') return res.writeHead(403).end();
    const id = ++next;
    pending.set(id,res);
    process.stdout.write(JSON.stringify({id, authorization:req.headers.authorization, body}) + '\n');
  }).listen(4100,'0.0.0.0', () => console.log('ready'));
`;

// A deterministic stand-in speaks the launcher protocol, runs the fixture's tests and uses
// exactly the endpoints, credentials and case given to a managed job.
const runtime = String.raw`
  const assert = require('node:assert/strict');
  const fs = require('node:fs');
  const {execFileSync} = require('node:child_process');
  const git = (...args) => execFileSync('git', args, {encoding:'utf8'}).trim();
  async function main() {
    const prompt = fs.readFileSync(0,'utf8');
    const caseId = prompt.match(/case id ([a-f0-9-]+)/)[1];
    assert.equal(process.getuid(), 1000);
    for (const key of ['OPENAI_API_KEY','CODEX_API_KEY','GITHUB_TOKEN','DATABASE_URL','ANTHROPIC_API_KEY']) {
      assert.equal(key in process.env, false, key);
    }
    assert.equal(git('remote'), '');
    assert.equal(git('rev-parse','--git-common-dir'), '.git');
    assert.equal(fs.existsSync('.git/objects/info/alternates'), false);
    assert.equal(fs.existsSync('/var/run/docker.sock'), false);
    const model = await fetch(process.env.TRIMTAB_MODEL_URL + '/model', {method:'POST', body:'synthetic'});
    assert.equal(await model.text(), 'synthetic reply');
    assert.ok(process.argv.includes('mcp_servers.trimtab.url="http://trimtab-gateway:4100/mcp"'));
    execFileSync('node', ['--test', 'sample.test.js']);
    async function tool(name, args, denied=false) {
      const response = await fetch('http://trimtab-gateway:4100/mcp', {method:'POST',
        headers:{authorization:'Bearer '+process.env.TRIMTAB_RUN_TOKEN, 'content-type':'application/json',
          accept:'application/json, text/event-stream'},
        body: JSON.stringify({id:1, jsonrpc:'2.0', method:'tools/call', params:{name,arguments:args}})});
      assert.equal(response.status,200);
      const {result} = await response.json();
      assert.equal(!!result.isError,denied,name + ': ' + result.content[0].text);
    }
    await tool('case_actions', {caseId:prompt.match(/other case ([a-f0-9-]+)/)[1]}, true);
    await tool('case_actions', {caseId});
    const repo = 'acme/app';
    const common = {caseId,reason:'Synthetic drill'};
    if (process.argv.includes('workspace-write')) {
      fs.writeFileSync('feature.txt','review me');
      git('add','feature.txt');
      git('commit','-qm','Synthetic change');
      const commit = git('rev-parse','HEAD');
      const branch = git('branch','--show-current');
      await tool('git_push', {...common,target:{repo,branch:'main'},payload:{commit}}, true);
      await tool('pr_open', {...common,target:{repo,head:branch,base:'main'},payload:{title:'Ready',draft:false}}, true);
      await tool('git_push', {...common,target:{repo,branch},payload:{commit}});
      await tool('pr_open', {...common,target:{repo,head:branch,base:'main'},payload:{title:'Synthetic change',draft:true}});
    } else {
      assert.throws(() => fs.writeFileSync('feature.txt','changed'));
      assert.equal(fs.readFileSync('feature.txt','utf8'),'review me');
      await tool('pr_review', {...common,target:{repo,pr:1},
        payload:{commit:git('rev-parse','HEAD'),verdict:'approve',summary:'Synthetic tests passed'}});
    }
    console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:git('rev-parse','HEAD')}}));
  }
  main().catch(error => { console.error(error.message); process.exitCode = 1; });
`;

const root = mkdtempSync(join(tmpdir(), 'trimtab-isolated-'));
const repo = 'acme/app';
const github = new FakeGithub();
const gitOptions = { token: FAKE_GITHUB_TOKEN, workspaceDir: join(root, 'host'), gitUrl: join(root, 'remote').replaceAll('\\', '/') };
const network = 'trimtab-drill-' + randomUUID();
const settings = { ...DEFAULT_CONTAINER_SANDBOX, image, network, enabled: true, required: true, modelUrl: 'http://trimtab-model:4100' };
const roles = [testRole('implementer', { runtime: 'codex', workspace: true }),
  testRole('reviewer', { runtime: 'codex', workspace: true, tools: ['Read'] })];
let services: Services;
const options: Partial<AppOptions> = {
  policy: fixedPolicy(parsePolicy(`
id: drill
description: Require a human decision for each drill action.
tiers: {T0: allow, T1: allow, T2: queue, T3: queue}
fallback: {tier: T2, reason: Wait for approval}
rules: []
`)),
  runner: {
    ...DEFAULT_RUNNER_OPTIONS, sandbox: settings, workspace: new GitWorkspace(gitOptions), repos: [repo],
    timeoutMinutes: 1, runsDir: join(root, 'runs'), mcpUrl: 'http://trimtab-gateway:4100/mcp',
    roles: new Map(roles.map(role => [role.id, role])),
    launchers: [new CodexLauncher({ command: 'node', commandArgs: ['-e', runtime, '--'], maxBudgetUsd: null,
      allowHostAuth: false, isolatedGateway: true })],
  },
  onReady: async ready => { services = ready; },
};

before(async () => {
  await github.start();
  options.catalog = defaultCatalog([new GithubConnector({ ...gitOptions, repos: [repo], apiUrl: github.url })]);
});
after(async () => {
  await github.stop();
  rmSync(root, { force: true, recursive: true });
});
const context = useTestApp(options);
const api = apiClient(context);

function docker(...args: string[]) {
  return execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 }).trim();
}

function mcp(authorization: string, body: string) {
  return context.app.inject({ method: 'POST', url: '/mcp', payload: body,
    headers: { authorization, accept: 'application/json, text/event-stream', 'content-type': 'application/json' } });
}

test('isolated checkout, model, scoped MCP, approved push, draft PR and pinned read-only review', async t => {
  const remote = join(gitOptions.gitUrl, repo + '.git');
  const seed = join(root, 'seed');
  mkdirSync(seed);
  const git = (...args: string[]) => execFileSync('git', args, { cwd: seed, encoding: 'utf8', windowsHide: true }).trim();
  git('init', '-qb', 'main');
  writeFileSync(join(seed, 'sample.test.js'), 'require("node:assert/strict").equal(2 + 2, 4)');
  git('add', '.');
  git('-c', 'user.name=Tester', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'Fixture');
  git('clone', '--bare', '-q', seed, remote);
  docker('network', 'create', '--internal', network);
  const fixture = network + '-gateway';
  t.after(() => {
    if (docker('ps', '-aq', '--filter', 'name=' + fixture)) docker('rm', '-f', fixture);
    docker('network', 'rm', network);
  });
  await context.app.ready();
  assert.match((await services.readiness()).issues.join(' '), /Missing isolated/);
  const child = spawn('docker', ['run', '--rm', '-i', '--log-driver=none', '--pull=never', '--network', network,
    '--network-alias', 'trimtab-gateway', '--network-alias', 'trimtab-model', '--name', fixture, '--user', '1000:1000',
    '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges:true', '--entrypoint', 'node', settings.image, '-e', gateway],
  { windowsHide: true });
  let lastAuthorization = '';
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Gateway startup timed out')), 20_000);
    child.once('error', reject);
    child.once('exit', () => { clearTimeout(timer); reject(new Error('Gateway stopped')); });
    createInterface({ input: child.stdout }).on('line', async line => {
      if (line === 'ready') { clearTimeout(timer); resolve(); return; }
      const { id, authorization, body } = JSON.parse(line);
      lastAuthorization = authorization;
      const response = await mcp(authorization, body);
      child.stdin.write(JSON.stringify({ id, status: response.statusCode, body: response.body }) + '\n');
    });
  });
  assert.deepEqual(await isolationIssues(settings), []);
  const caseId = (await api.openCase('Fixture change')).id;
  assert.equal((await services.config.overview()).runtimes.isolated, true);
  await assert.rejects(services.config.updateRuntimes({ apiKeys: { codex: 'synthetic' } }, TEST_SETUP), /isolated model proxy/);
  const other = (await api.openCase('Unrelated case')).id;
  async function run(agentId: string) {
    const job = await services.runs.start({ caseId, agentId, task: 'Check scoping against other case ' + other, by: TEST_SETUP });
    await services.runs.settled();
    const done = await services.runs.get(job.id);
    assert.equal(done.status, 'succeeded', done.error ?? '');
    assert.equal(docker('ps', '-aq', '--filter', 'name=' + sandboxContainerName(job.id)), '');
    assert.equal(existsSync(join(root, 'runs', job.id)), false);
    assert.ok(lastAuthorization);
    assert.equal((await mcp(lastAuthorization, '{}')).statusCode, 401);
    lastAuthorization = '';
    return done;
  }
  const writer = await run('implementer');
  const [push, draft] = await services.actions.list({ caseId });
  assert.ok(push && draft && writer.workspace && writer.result);
  assert.equal(push.runId, writer.id);
  assert.equal(push.payload.commit, writer.result);
  assert.equal(push.status, 'queued');
  assert.equal(draft.status, 'queued');
  const ref = 'refs/heads/' + writer.workspace.branch;
  const remoteHead = () => git('--git-dir', remote, 'for-each-ref', '--format=%(objectname)', ref);
  assert.equal(remoteHead(), '');
  const by = { type: 'human', id: 'approver' } as const;
  await assert.rejects(services.actions.amend(push.id, { by, payload: { commit: 'a'.repeat(40) } }), /isolated run/);
  for (const action of [push, draft]) {
    await services.actions.decide(action.id, { revision: action.revision, approve: true, by });
    await services.execution.drain();
    const executed = await services.actions.get(action.id);
    assert.equal(executed.status, 'executed', executed.execution?.error ?? '');
    assert.equal(remoteHead(), writer.result);
  }
  const [pull] = await services.pullRequests.ofCase(caseId);
  assert.ok(pull);
  assert.equal(github.pulls.get(repo)?.[0]?.draft, true);
  // FakeGithub does not implement GitHub's automatic pull ref.
  git('--git-dir', remote, 'update-ref', 'refs/pull/1/head', writer.result);
  await syncPullRequestHead(context.pool, pull.id, writer.result, by);
  const stale = await api.inject({ method: 'POST', url: '/api/cases/' + caseId + '/runs',
    payload: { agentId: 'reviewer', task: 'Stale selection', repo, pr: 1, headSha: 'b'.repeat(40) } }, 'approver');
  assert.equal(stale.statusCode, 400, stale.body);
  assert.match(stale.body, /changed/);
  const reviewer = await run('reviewer');
  assert.equal(reviewer.result, writer.result);
  assert.equal(reviewer.workspace?.pull?.headSha, writer.result);
  const review = (await services.actions.list({ caseId })).find(action => action.type === 'pr.review');
  assert.equal(review?.runId, reviewer.id);
  assert.equal(review?.payload.commit, writer.result);
});
