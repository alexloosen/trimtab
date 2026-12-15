import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { graph } from '../src/lib/workflow-template.ts';
import { stepTemplate, workerTemplate, type WorkerStep } from '../src/lib/worker-template.ts';

const steps: WorkerStep[] = ['check', 'claim', 'report', 'propose', 'outcome'];
const parentId = 'workerExampleParent';
const selected = { id: '55555555-2222-4333-8444-555555555555', workflowId: parentId, reporterId: 'trainer',
  step: 'notify', mode: 'govern' } as const;
const children = steps.map(kind => ({
  ...workerTemplate(kind, 'http://127.0.0.1:4100', 'default', 'trainer'), id: 'workerExample' + kind,
}));

function parent() {
  const { node, link, flow, branch } = graph('Rehearse a ticket');
  const manual = node('Start', 'manualTrigger', 1, 0, 0, {});
  const run = "={{ $('Claim').first().json.run }}";
  function call(kind: WorkerStep | 'mapped', name: string, x: number, value: Record<string, unknown>) {
    return node(name, 'executeWorkflow', 1.3, x, 0, {
      source: 'database', workflowId: { __rl: true, mode: 'id', value: 'workerExample' + kind },
      workflowInputs: { mappingMode: 'defineBelow', value, matchingColumns: [], schema: Object.entries(value).map(([id, field]) => ({
        id, displayName: id, type: id === 'run' ? 'object' : typeof field, display: true, required: false,
      })) },
      options: { waitForSubWorkflow: true },
    });
  }
  const input = { externalRef: 'fitness:42', title: 'Export a training plan', step: 'delivery', requestRevision: 1,
    execution: '={{ String($execution.id) }}', workflow: '={{ String($workflow.id) }}', source: {} };
  const claim = call('claim', 'Claim', 1, input);
  const progress = call('report', 'Progress', 2, { run, sequence: 2, status: 'running', stage: 'Preparing', reportedAgent: 'trainer' });
  const proposal = call('propose', 'Propose', 3, { run, proposalKey: 'deliver', type: 'ticket.comment',
    target: { board: 'training', ticket: '42' }, payload: { body: 'Ready' }, reason: 'Respond to the request' });
  const outcome = call('outcome', 'Read', 4, { actionId: '={{ $json.id }}' });
  const finish = call('report', 'Finish', 5, { run, sequence: 3, status: 'succeeded', stage: 'Done', reportedAgent: '' });
  const retry = call('claim', 'Repeat', 6, input);
  const valid = branch('Check duplicate result', 7, 0, "$json.outcome === 'already_completed' && !$json.run");
  link(manual, claim);
  link(claim, progress);
  link(progress, proposal);
  link(proposal, outcome);
  link(outcome, finish);
  link(finish, retry);
  link(retry, valid);
  link(valid, call('mapped', 'Selected step', 8, { externalRef: input.externalRef, title: input.title,
    execution: input.execution, workflow: input.workflow, requestRevision: 1 }));
  link(valid, node('Duplicate grant', 'stopAndError', 1, 8, 1, { errorMessage: 'Second grant' }), 1);
  return { ...flow, id: parentId };
}

const fixture = `
const { createServer } = require('node:http');
const { appendFileSync } = require('node:fs');
const assert = require('node:assert/strict');
const id = '11111111-2222-4333-8444-555555555555';
const externalRunId = '22222222-2222-4333-8444-555555555555';
const actionId = '33333333-2222-4333-8444-555555555555';
let execution;
createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const data = JSON.parse(text || '{}');
  assert.equal(req.headers.authorization, 'Bearer offline-only');
  assert.equal(req.headers['x-trimtab-worker'], 'default/trainer');
  const event = req.url.split('/').pop();
  let result = { recorded: true };
  switch (req.url) {
    case '/api/workflow-steps/${selected.id}/probe':
      result = {verified:true,reporterId:'trainer',step:'notify'};
      break;
    case '/api/workflow-steps/${selected.id}/start':
      assert.deepEqual(data, {externalRef:'fitness:42', title:'Export a training plan',
        execution:execution.slice(4), workflow:'${parentId}', requestRevision:1});
      result = {outcome:'start',run:{caseId:id,externalRunId}};
      break;
    case '/api/external-runs/capabilities':
      result = {version:2, reporterId:'trainer', stepClaims:1, proposalKeys:1};
      break;
    case '/api/cases':
      assert.deepEqual(data, {externalRef:'fitness:42', title:'Export a training plan', source:'n8n'});
      result = {id};
      break;
    case '/api/cases/' + id + '/external-claims':
      assert.equal(data.workflowId,'${parentId}');
      assert.equal(data.step,'delivery');
      assert.equal(data.requestRevision,1);
      if (execution) assert.equal(data.executionId, execution);
      result = execution ? {outcome:'already_completed'} : {outcome:'start',externalRunId};
      execution = data.executionId;
      break;
    case '/api/cases/' + id + '/external-runs':
      assert.equal(data.externalRunId,externalRunId);
      assert.equal(data.executionId,execution);
      assert.equal(data.details.workflowId,'${parentId}');
      assert.equal(data.sequence, data.status === 'running' ? 2 : 3);
      assert.equal(data.reportedAgent, data.status === 'running' ? 'trainer' : undefined);
      break;
    case '/api/actions':
      assert.equal(data.caseId,id);
      assert.equal(data.externalRunId,externalRunId);
      assert.equal(data.proposalKey,'deliver');
      assert.deepEqual(data.payload,{body:'Ready'});
      result = {id:actionId,status:'queued'};
      break;
    case '/api/actions/' + actionId + '/outcome':
      result = {event:'finished',status:'executed',actionId};
      break;
    default: throw Error('Unexpected request');
  }
  appendFileSync('/tmp/events', (data.status || event) + '\\n');
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify(result));
}).listen(4100,'127.0.0.1');
`;

test('a stock n8n parent calls reusable helpers, receives no repeated grant and starts a mapped step', { timeout: 180_000 }, () => {
  const credential = { id: 'workerFixture', name: 'Isolated', type: 'httpHeaderAuth',
    data: { name: 'Authorization', value: 'Bearer offline-only' } };
  const mapped = [true, false].map(check => ({ ...stepTemplate(selected, 'http://127.0.0.1:4100', 'default', check),
    id: check ? 'workerExampleprobe' : 'workerExamplemapped' }));
  const flows = [...children, ...mapped, parent()].map(flow => ({
    ...flow, nodes: flow.nodes.map(node => node.type.endsWith('.httpRequest') ? {
      ...node, credentials: { httpHeaderAuth: { id: credential.id, name: credential.name } },
    } : node),
  }));
  const script = `set -eu
node -e 'let raw="";process.stdin.on("data",c=>raw+=c).on("end",()=>{
  const {flows,credentials,fixture}=JSON.parse(raw);
  const fs=require("node:fs");
  fs.writeFileSync("/tmp/helpers.json",JSON.stringify(flows));
  fs.writeFileSync("/tmp/auth.json",JSON.stringify(credentials));
  fs.writeFileSync("/tmp/fixture.cjs",fixture);
})'
n8n import:credentials --input=/tmp/auth.json >/tmp/credlog || { tail -c 800 /tmp/credlog; exit 1; }
n8n import:workflow --input=/tmp/helpers.json >/tmp/flowlog || { tail -c 800 /tmp/flowlog; exit 1; }
for helper in claim report propose outcome mapped; do
  n8n publish:workflow --id=workerExample$helper >/tmp/publish || { tail -c 800 /tmp/publish; exit 1; }
done
node /tmp/fixture.cjs &
n8n execute --id=workerExamplecheck >/tmp/result || { head -c 1200 /tmp/result; exit 1; }
n8n execute --id=workerExampleprobe >/tmp/result || { head -c 1200 /tmp/result; exit 1; }
n8n start >/tmp/server 2>&1 &
node -e 'const {setTimeout: delay} = require("node:timers/promises");
(async()=>{ for(let i=0;i<80;i++){
  if((await fetch("http://127.0.0.1:5678/healthz/readiness").catch(()=>null))?.ok) return;
  await delay(250);
} process.exit(1) })()' || { tail -c 1500 /tmp/server; exit 1; }
N8N_RUNNERS_BROKER_PORT=5681 n8n execute --id=${parentId} >/tmp/result || { tail -c 800 /tmp/server; head -c 1700 /tmp/result; exit 1; }
cat /tmp/events`;
  const result = execFileSync('docker', ['run', '--rm', '--pull=never', '--network', 'none', '-i',
    '-e', 'N8N_DIAGNOSTICS_ENABLED=false', '-e', 'N8N_VERSION_NOTIFICATIONS_ENABLED=false', '-e', 'N8N_TEMPLATES_ENABLED=false',
    '--entrypoint', '/bin/sh', 'docker.n8n.io/n8nio/n8n:2.45.6', '-c', script],
  { input: JSON.stringify({ flows, credentials: [credential], fixture }), encoding: 'utf8', timeout: 170_000 });
  assert.match(result, /capabilities\nprobe\ncapabilities\ncases\nexternal-claims\ncapabilities\nrunning\ncapabilities\nactions\ncapabilities\noutcome\ncapabilities\nsucceeded\ncapabilities\ncases\nexternal-claims\nstart/);
});
