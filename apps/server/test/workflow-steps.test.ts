import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { after, before, beforeEach, test } from 'node:test';
import { defaultCatalog, N8nDiscovery } from '@trimtab/connectors';
import type { DiscoveredWorkflow, StepMode, WorkflowStep, WorkflowStepOverview } from '@trimtab/core';
import { loadConfig } from '../src/config.ts';
import { createServices } from '../src/services/index.ts';
import { apiClient, fixedPolicy, TEST_SETUP, useTestApp } from './helpers.ts';

const requests: string[] = [];
const apiKey = 'discovery-fixture';
const config = loadConfig({});
let revision = 'original';
let redirect = false;
let deliveries = 0;
const server = createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  requests.push(request.method + ' ' + url.pathname);
  response.setHeader('content-type', 'application/json');
  if (redirect) {
    response.writeHead(302, { location: '/private' }).end();
    return;
  }
  if (request.headers['x-n8n-api-key'] !== apiKey || url.searchParams.get('excludePinnedData') !== 'true') {
    response.writeHead(403).end('private upstream error');
    return;
  }
  const workflow = {
    id: 'demo', name: 'Training plan', active: true, activeVersionId: revision,
    nodes: [{ id: 'draft', name: 'Unpublished draft', type: 'n8n-nodes-base.code' }],
    activeVersion: { versionId: revision, nodes: [
      { id: 'intake', name: 'New ticket', type: 'n8n-nodes-base.webhook' },
      { id: 'worker', name: 'Prepare plan', type: '@n8n/n8n-nodes-langchain.agent', credentials: { private: 'provider-ref' } },
      { id: 'send', name: 'Send plan', type: 'n8n-nodes-base.httpRequest', disabled: revision !== 'original',
        parameters: { method: 'POST', url: 'https://private.example.org', body: 'private sample' } },
    ] },
  };
  if (url.pathname === '/api/v1/workflows/demo') response.end(JSON.stringify(workflow));
  else if (!url.searchParams.has('cursor')) response.end(JSON.stringify({ data: [workflow], nextCursor: 'https://example.org/a?b=c&d' }));
  else if (url.searchParams.get('cursor') === 'https://example.org/a?b=c&d') {
    response.end(JSON.stringify({ data: [{ id: 'other', name: apiKey, active: false, nodes: [
      { type: 'n8n-nodes-base.code', name: 'Legacy node without an ID' },
    ] }], nextCursor: null }));
  } else response.writeHead(400).end();
});

before(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  config.n8nDiscovery = { url: 'http://127.0.0.1:' + address.port, apiKey };
});
after(() => server.close());
beforeEach(() => {
  requests.length = 0;
  revision = 'original';
  redirect = false;
  deliveries = 0;
});

const catalog = defaultCatalog([{
  id: 'training', actionTypes: defaultCatalog().specs().filter(s => s.type === 'mail.send'),
  describe: () => ({ name: 'Local delivery fixture', real: true, details: [] }),
  async execute() { deliveries++; return { summary: 'Delivered to fixture' }; },
}]);
const context = useTestApp({ config, catalog, runBackgroundJobs: false });
const api = apiClient(context);
const root = '/api/workflow-steps';
const ticket = { externalRef: 'training:42', title: 'Send training plan', execution: '75', workflow: 'demo', requestRevision: 1 };
const admin = (path: string, payload = {}) => api.inject({ method: 'POST', url: root + path, payload });
const worker = (token: string, path: string, payload = {}) => context.app.inject({
  method: 'POST', url: root + path, headers: { authorization: 'Bearer ' + token }, payload,
});
const overview = async () => (await api.inject({ method: 'GET', url: root })).json<WorkflowStepOverview>();
async function select(nodeId: string, mode: StepMode) {
  const [workflow] = (await admin('/discover')).json<DiscoveredWorkflow[]>();
  assert.ok(workflow);
  const response = await admin('', { reporterId: 'trainer', workflowId: workflow.id, revision: workflow.revision,
    nodeId, step: nodeId, mode, ...(mode === 'govern' && { actionType: 'mail.send' }) });
  assert.equal(response.statusCode, 200, response.body);
  return '/' + response.json<WorkflowStep>().id;
}

async function activate(token: string, node: string, mode: StepMode) {
  const path = await select(node, mode);
  const testResult = await worker(token, path + '/probe');
  assert.equal(testResult.statusCode, 200, testResult.body);
  const response = await admin(path + '/activate', { version: 2 });
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.json().coverage, 'unverified');
  return path;
}

test('discovery is explicit, admin-only and returns published step metadata without upstream credentials or payloads', async () => {
  assert.deepEqual(await overview(), { configured: true, actionTypes: ['mail.send'], links: [] });
  assert.equal((await api.inject({ method: 'POST', url: root + '/discover' }, 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'GET', url: root }, 'auditor')).statusCode, 403);
  assert.deepEqual(requests, []);
  const scan = await admin('/discover');
  assert.equal(scan.statusCode, 200, scan.body);
  const workflows = scan.json<DiscoveredWorkflow[]>();
  assert.equal(workflows.length, 2);
  assert.equal(workflows[1]?.unavailableNodes, 1);
  assert.deepEqual(workflows[1]?.nodes, []);
  assert.deepEqual(workflows[0]?.nodes.map(n => n.role), ['trigger', 'worker', 'write']);
  assert.doesNotMatch(scan.body, /draft|provider-ref|private|parameters|credentials|discovery-fixture/i);
  assert.deepEqual(requests, ['GET /api/v1/workflows', 'GET /api/v1/workflows']);
  assert.deepEqual((await overview()).links, []);
  assert.deepEqual(await context.services.cases.list(), []);
  assert.ok(config.n8nDiscovery);
  assert.throws(() => new N8nDiscovery({ apiKey, url: 'http://example.org' }), /HTTPS/);
  const unauthorized = new N8nDiscovery({ ...config.n8nDiscovery, apiKey: 'wrong' });
  await assert.rejects(unauthorized.list(), /n8n refused access/);
  redirect = true;
  const refused = await admin('/discover');
  assert.equal(refused.statusCode, 409);
  assert.doesNotMatch(refused.body, /discovery-fixture|private/);
  assert.ok(requests.every(path => path === 'GET /api/v1/workflows'));
});

test('a stale scan, an unregistered reporter, a controlled trigger and a simulated write cannot create mappings', async () => {
  const [workflow] = (await admin('/discover')).json<DiscoveredWorkflow[]>();
  assert.ok(workflow);
  const selection = { workflowId: 'demo', reporterId: 'trainer', nodeId: 'intake',
    revision: workflow.revision, step: 'intake', mode: 'observe' };
  assert.equal((await admin('', selection)).statusCode, 409);
  await api.registerAgent('trainer');
  assert.equal((await admin('', { ...selection, mode: 'control' })).statusCode, 400);
  assert.equal((await admin('', { ...selection, nodeId: 'send', mode: 'govern', actionType: 'ticket.comment' })).statusCode, 400);
  revision = 'different';
  assert.equal((await admin('', selection)).statusCode, 409);
  assert.deepEqual((await overview()).links, []);
  assert.ok(!(await api.auditEntries()).some(entry => entry.eventType.startsWith('workflow_step.')));
  const blank = await context.services.workflowSteps.overview();
  assert.equal(blank.configured, false);
  assert.deepEqual(blank.actionTypes, []);
  assert.throws(() => context.services.workflowSteps.discover(), /Configure read-only/);
});

test('only the selected reporter can test, and activation pins the tested parent revision and credential', async () => {
  const token = await api.registerAgent('trainer');
  const other = await api.registerAgent('other');
  const path = await select('worker', 'control');
  assert.equal((await admin(path + '/activate', { version: 1 })).statusCode, 409);
  assert.equal((await worker(token, path + '/start', ticket)).statusCode, 409);
  assert.equal((await worker(other, path + '/probe')).statusCode, 403);
  revision = 'wired';
  assert.equal((await worker(token, path + '/probe')).json().verified, true);
  assert.equal((await admin(path + '/activate', { version: 1 })).statusCode, 409);
  revision = 'updated';
  assert.equal((await admin(path + '/activate', { version: 2 })).statusCode, 409);
  assert.equal((await worker(token, path + '/probe')).json().verified, true);
  assert.equal((await admin(path + '/activate', { version: 3 })).json().status, 'active');
  assert.equal((await worker(token, path + '/start', { ...ticket, workflow: 'other' })).statusCode, 403);
  assert.equal((await worker(token, path + '/start', { ...ticket, requestRevision: undefined })).statusCode, 400);
  revision = 'another';
  assert.equal((await worker(token, path + '/start', ticket)).statusCode, 409);
  assert.deepEqual(await context.services.cases.list(), []);
  const replacement = await context.services.agents.rotateToken('trainer', TEST_SETUP);
  assert.equal((await overview()).links[0]?.status, 'credential_changed');
  assert.equal((await worker(replacement.token, path + '/start', ticket)).statusCode, 409);
  assert.equal((await worker(replacement.token, path + '/probe')).statusCode, 200);
  assert.equal((await admin(path + '/activate', { version: 5 })).json().status, 'active');
  redirect = true;
  assert.equal((await admin(path + '/disconnect', { version: 6 })).statusCode, 200);
  assert.deepEqual((await overview()).links, []);
  assert.equal((await api.verify()).ok, true);
});

test('a direct write must be disabled and a changed parent can be checked again without replacing its helper', async () => {
  const token = await api.registerAgent('trainer');
  const send = await select('send', 'govern');
  const liveWrite = await worker(token, send + '/probe');
  assert.equal(liveWrite.statusCode, 409);
  assert.match(liveWrite.body, /Disable/);
  revision = 'wired';
  assert.equal((await worker(token, send + '/probe')).statusCode, 200);
  assert.equal((await admin(send + '/activate', { version: 2 })).json().node.disabled, true);
  assert.equal((await worker(token, send + '/probe')).statusCode, 409);
  const granted = (await worker(token, send + '/start', ticket)).json().run;
  assert.ok(granted);
  revision = 'another-step-added';
  assert.equal((await worker(token, send + '/probe')).statusCode, 200);
  assert.equal((await worker(token, send + '/start', ticket)).statusCode, 409);
  assert.equal((await admin(send + '/activate', { version: 4 })).json().coverage, 'unverified');
  const stale = api.actionBody(granted.caseId, { externalRunId: granted.externalRunId, proposalKey: 'old-activation' });
  assert.equal((await api.proposeRaw(token, stale)).statusCode, 403);
  assert.equal((await worker(token, send + '/start', ticket)).json().outcome, 'already_running');
  assert.equal((await api.verify()).ok, true);
});

test('one parent can observe, control and govern distinct steps with evidence restricted to each activation', async () => {
  revision = 'wired';
  const token = await api.registerAgent('trainer');
  const intake = await activate(token, 'intake', 'observe');
  const workerPath = await activate(token, 'worker', 'control');
  const send = await activate(token, 'send', 'govern');
  const start = (path: string) => worker(token, path + '/start', ticket);
  const seen = (await start(intake)).json();
  assert.equal(seen.outcome, 'observed');
  assert.equal((await start(intake)).json().outcome, 'already_reported');
  const controlled = (await start(workerPath)).json();
  assert.equal(controlled.outcome, 'start');
  assert.equal((await start(workerPath)).json().outcome, 'already_running');
  const caseId = seen.run.caseId;
  assert.equal(controlled.run.caseId, caseId);
  const propose = (externalRunId: string, changes = {}) =>
    api.proposeRaw(token, api.actionBody(caseId, { externalRunId, proposalKey: 'send-plan', ...changes }));
  assert.equal((await propose(seen.run.externalRunId)).statusCode, 403);
  assert.equal((await propose(controlled.run.externalRunId)).statusCode, 403);
  const coverage = async () => Object.fromEntries((await overview()).links.map(link => [link.step, link.coverage]));
  assert.deepEqual(await coverage(), { intake: 'observed', worker: 'controllable', send: 'unverified' });
  const granted = (await start(send)).json();
  assert.equal(granted.outcome, 'start');
  const { executionId, externalRunId } = granted.run;
  const heartbeat = await context.app.inject({ method: 'POST', url: '/api/cases/' + caseId + '/external-runs',
    headers: { authorization: 'Bearer ' + token }, payload: { executionId, externalRunId, attempt: 1, sequence: 2,
      status: 'running', details: { workflowId: 'demo' } } });
  assert.equal(heartbeat.statusCode, 200, heartbeat.body);
  assert.equal((await coverage()).send, 'controllable');
  assert.equal((await propose(externalRunId, { proposalKey: undefined })).statusCode, 403);
  const copy = await propose(externalRunId);
  assert.equal(copy.statusCode, 200, copy.body);
  const actionId = copy.json().id;
  assert.equal((await propose(externalRunId)).json().id, actionId);
  assert.equal((await propose(externalRunId, { proposalKey: 'repeat' })).statusCode, 409);
  assert.equal((await coverage()).send, 'controllable');
  assert.equal((await api.inject({ method: 'POST', url: '/api/actions/' + actionId + '/approve', payload: { revision: 1 } }, 'approver')).statusCode, 200);
  assert.equal((await coverage()).send, 'controllable');
  const services = createServices(context.pool, fixedPolicy(context.policy), { catalog });
  assert.equal((await services.execution.runOnce())?.status, 'executed');
  assert.equal(deliveries, 1);
  assert.deepEqual(await coverage(), { intake: 'observed', worker: 'controllable', send: 'policy-enforced' });
  assert.equal((await overview()).links.find(s => s.step === 'send')?.actionId, actionId);
  const history = await context.services.cases.history(caseId);
  assert.match(JSON.stringify(history.events), /Training plan · Send plan/);
  assert.equal((await admin(send + '/disconnect', { version: 3 })).statusCode, 200);
  assert.equal((await start(send)).statusCode, 409);
  await activate(token, 'send', 'govern');
  assert.equal((await coverage()).send, 'unverified');
  assert.ok(requests.every(path => path.startsWith('GET ')));
  assert.equal((await api.verify()).ok, true);
});
