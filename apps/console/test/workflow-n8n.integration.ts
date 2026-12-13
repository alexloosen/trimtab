import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { executorTemplate, workflowTemplate } from '../src/lib/workflow-template.ts';

// No network interface other than the container's own loopback. The fixture accepts only a disposable header.
const fixture = `
const { createServer } = require('node:http');
const { appendFileSync } = require('node:fs');
createServer(async (req, res) => {
  let text = '';
  for await (const chunk of req) text += chunk;
  const data = JSON.parse(text || '{}');
  if (req.headers.authorization !== 'Bearer disconnected-test') {
    res.writeHead(401).end();
    return;
  }
  let answer = {recorded: true};
  if (req.url.endsWith('/start')) {
    if (!data.execution || !data.workflow || data.data.number !== 'INV-42' || data.data.total !== '125') {
      res.writeHead(400).end();
      return;
    }
    answer = {outcome:'start',externalRunId:'run'};
  }
  if (req.url.endsWith('/propose')) answer = {actionId:'one',status:'queued'};
  if (req.url.endsWith('/outcome')) answer = {event:'finished',actionId:'one',status:'executed'};
  appendFileSync('/tmp/events', (data.event || req.url.split('/').pop()) + '\\n');
  res.setHeader('content-type','application/json');
  res.end(JSON.stringify(answer));
}).listen(4100,'127.0.0.1');
`;

const exerciseWebhook = `
const assert = require('node:assert/strict');
const { setTimeout: delay } = require('node:timers/promises');
(async () => {
  const origin = 'http://127.0.0.1:5678';
  for (let i = 0; i < 120; i++) {
    if ((await fetch(origin + '/healthz/readiness').catch(() => null))?.ok) break;
    await delay(250);
  }
  const request = (body, token = 'test-webhook') => fetch(origin + '/webhook/trimtab-workflow-write', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-trimtab-token': token }, body: JSON.stringify(body),
  });
  const probe = { event: 'probe', challenge: 'test-challenge' };
  // The HTTP listener can answer readiness before n8n registers the published routes.
  let denied = await request(probe, 'wrong');
  for (let i = 0; i < 30 && denied.status === 404; i++) {
    await delay(500);
    denied = await request(probe, 'wrong');
  }
  assert.ok([401, 403].includes(denied.status), String(denied.status));
  const response = await request(probe);
  const text = await response.text();
  assert.equal(response.status, 200, text);
  assert.deepEqual(JSON.parse(text), {challenge: probe.challenge});
  const actionId = 'c41e37da-d17a-4321-9e7d-1bdd70d612be';
  const receipt = await request({ event: 'execute', type: 'workflow.write', actionId });
  assert.equal((await receipt.json()).recorded, true);
  assert.equal((await request({event: 'unexpected'})).status, 400);
})();
`;

test('stock n8n imports all templates and executes the guided path using only the isolated fixture', { timeout: 180_000 }, () => {
  const base = 'http://127.0.0.1:4100';
  const mapping = { name: 'Invoice intake', id: 'offline', reporterId: 'invoices', fields: ['region'],
    reference: 'number', title: 'label', source: 'link' };
  const writer = { ...mapping, write: { step: 'Post invoice', revision: 'revision', amount: 'total', threshold: 100, timeoutMinutes: 5 } };
  const samples = [workflowTemplate(mapping, base, true), workflowTemplate(mapping, base),
    executorTemplate(base), workflowTemplate(writer, base)];
  const credential = { id: 'isolatedFixture1', name: 'Fixture', type: 'httpHeaderAuth',
    data: { name: 'Authorization', value: 'Bearer disconnected-test' } };
  const webhook = { id: 'isolatedFixture2', name: 'Webhook', type: 'httpHeaderAuth',
    data: { name: 'x-trimtab-token', value: 'test-webhook' } };
  const flows = samples.map((flow, index) => ({
    ...flow, id: 'trimtabExample0' + index,
    nodes: flow.nodes.map(node => {
      if (!node.type.endsWith('.httpRequest') && !node.type.endsWith('.webhook')) return node;
      const { id, name } = node.type.endsWith('.webhook') ? webhook : credential;
      return { ...node, credentials: { httpHeaderAuth: { id, name } } };
    }),
  }));
  const script = `set -eu
node -e 'let raw="";process.stdin.on("data",c=>raw+=c).on("end",()=>{
  const {flows,credentials,fixture,exerciseWebhook}=JSON.parse(raw);
  const fs=require("node:fs");
  fs.writeFileSync("/tmp/flows.json",JSON.stringify(flows));
  fs.writeFileSync("/tmp/auth.json",JSON.stringify(credentials));
  fs.writeFileSync("/tmp/fixture.cjs",fixture);
  fs.writeFileSync("/tmp/webhook.cjs",exerciseWebhook);
})'
n8n import:credentials --input=/tmp/auth.json > /tmp/credlog || { tail -c 800 /tmp/credlog; exit 1; }
n8n import:workflow --input=/tmp/flows.json > /tmp/flowlog || { tail -c 800 /tmp/flowlog; exit 1; }
node /tmp/fixture.cjs &
n8n execute --id=trimtabExample03 > /tmp/result || { head -c 1300 /tmp/result; exit 1; }
n8n publish:workflow --id=trimtabExample02
n8n start > /tmp/n8n-log 2>&1 &
node /tmp/webhook.cjs || { head -c 2200 /tmp/n8n-log; exit 1; }
cat /tmp/events`;
  const output = execFileSync('docker', ['run', '--rm', '--pull=never', '--network', 'none', '-i',
    '-e', 'N8N_DIAGNOSTICS_ENABLED=false', '-e', 'N8N_VERSION_NOTIFICATIONS_ENABLED=false', '-e', 'N8N_TEMPLATES_ENABLED=false',
    '--entrypoint', '/bin/sh', 'docker.n8n.io/n8nio/n8n:2.45.6', '-c', script],
  { input: JSON.stringify({ flows, credentials: [credential, webhook], fixture, exerciseWebhook }), encoding: 'utf8', timeout: 170_000 });
  assert.match(output, /start\nprogress\nwaiting\npropose\noutcome\nsucceeded\ntest-receipt/);
});
