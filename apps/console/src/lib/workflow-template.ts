import type { WorkflowMapping } from '@trimtab/core';
import { selectedFields, validateMapping, WORKFLOW_WEBHOOK, WORKFLOW_WRITE } from '@trimtab/core/domain';

interface Node {
  name: string;
  type: string;
  typeVersion: number;
  id: string;
  position: [number, number];
  parameters: Record<string, unknown>;
  webhookId?: string;
}

type Edge = { node: string; type: 'main'; index: number };

export function graph(name: string, expectedWorker?: string) {
  const nodes: Node[] = [];
  const connections: Record<string, { main: Edge[][] }> = {};
  function node(label: string, type: string, typeVersion: number, x: number, y: number, parameters: Node['parameters']) {
    nodes.push({ id: crypto.randomUUID(), name: label, type: 'n8n-nodes-base.' + type, typeVersion, parameters,
      position: [x * 235, y * 220], ...(type === 'webhook' && { webhookId: crypto.randomUUID() }) });
    return label;
  }
  function link(from: string, to: string, output = 0) {
    const edges = (connections[from] ??= { main: [] }).main;
    while (edges.length <= output) edges.push([]);
    edges[output]?.push({ node: to, type: 'main', index: 0 });
  }
  function branch(label: string, x: number, y: number, expression: string) {
    return node(label, 'if', 2.2, x, y, { conditions: {
      options: { caseSensitive: true, typeValidation: 'strict', version: 2 },
      conditions: [{ id: crypto.randomUUID(), leftValue: '={{ ' + expression + ' }}', rightValue: '',
        operator: { type: 'boolean', operation: 'true', singleValue: true } }], combinator: 'and',
    }, options: {} });
  }
  function http(label: string, x: number, y: number, url: string, body?: string, method = 'POST') {
    return node(label, 'httpRequest', 4.2, x, y, {
      method, url, authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
      ...(expectedWorker && { sendHeaders: true,
        headerParameters: { parameters: [{ name: 'X-Trimtab-Worker', value: expectedWorker }] } }),
      ...(body && { sendBody: true, specifyBody: 'json', jsonBody: '={{ JSON.stringify(' + body + ') }}' }),
      options: { timeout: 15000, redirect: { redirect: { followRedirects: false } } },
    });
  }
  return { node, link, branch, http, flow: { name, active: false, nodes, connections, settings: { executionOrder: 'v1' } } };
}

export function apiBase(address: string) {
  const url = new URL(address);
  if (url.username || url.password) throw new Error('Use a service address without credentials.');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname))) {
    throw new Error('Use an HTTPS address for the shared service.');
  }
  return url.origin + '/api';
}

/** Recreate example values from the mapping. Never include pasted sample rows or credentials in an export. */
export function workflowTemplate(connection: WorkflowMapping & { id: string }, address: string, check = false) {
  validateMapping(connection);
  const api = apiBase(address);
  const path = api + '/workflows/' + connection.id;
  const { node, link, branch, http, flow } = graph('Trimtab · ' + connection.name + (check ? ' · Check delivery' : ''));
  const trigger = node('Run manually', 'manualTrigger', 1, 0, 0, {});
  if (check) {
    link(trigger, http('Check delivery', 1, 0, path + '/probe'));
    return flow;
  }
  const fields = selectedFields(connection);
  const example = node('Example item', 'set', 3.4, 1, 0, {
    assignments: { assignments: fields.map(name => ({
      id: crypto.randomUUID(), name, type: 'string',
      value: name === connection.reference ? 'INV-42' : name === connection.source ? 'https://example.org/invoices/42'
        : name === connection.write?.revision ? '1' : name === connection.write?.amount ? '125' : 'Example',
    })) }, options: {},
  });
  const selected = fields.map(key => JSON.stringify(key) + ': $json[' + JSON.stringify(key) + ']').join(', ');
  const start = http('Report start', 2, 0, path + '/start',
    `{execution: String($execution.id), workflow: String($workflow.id), data: { ${selected} } }`);
  const run = "$('Report start').first().json.externalRunId";
  const report = (label: string, x: number, y: number, event: string, sequence: number) =>
    http(label, x, y, path + '/report', `{runId: ${run}, event: ${event}, sequence: ${sequence}}`);
  const begin = branch('New execution?', 3, 0, "$json.outcome === 'start'");
  const progress = report('Report progress', 4, 0, "'progress'", 2);
  const waiting = report('Report wait', 5, 0, "'waiting'", 3);
  link(trigger, example);
  link(example, start);
  link(start, begin);
  link(begin, progress);
  link(progress, waiting);
  report('Report source error', 4, 1, "'failed'", 100);
  node('Wiring guide', 'stickyNote', 1, 1, 1, { width: 610, height: 235, content:
    '### One source item per execution\nReplace the manual trigger and example with your source. Select the reporter Header Auth credential on each HTTP request. Connect the error output of your own step to **Report source error**. Never connect a retry to the write. The false branch of **New execution?** stops here.' });
  if (!connection.write) {
    link(waiting, report('Report result', 6, 0, "'succeeded'", 4));
    return flow;
  }
  const proposal = http('Propose test write', 6, 0, path + '/propose', `{runId: ${run}}`);
  const wait = node('Wait for decision', 'wait', 1.1, 7, 0, { resume: 'timeInterval', amount: 15, unit: 'seconds' });
  const actionId = "$('Propose test write').first().json.actionId";
  const read = http('Read outcome', 8, 0, `=${api}/actions/{{ ${actionId} }}/outcome`, undefined, 'GET');
  const pending = branch('Still waiting?', 9, 0, "$json.event === 'pending'");
  const confirmed = branch('Write confirmed?', 10, 0, `$json.actionId === ${actionId} && $json.status === 'executed'`);
  link(waiting, proposal);
  link(proposal, wait);
  link(wait, read);
  link(read, pending);
  link(pending, wait);
  link(pending, confirmed, 1);
  link(confirmed, report('Report result', 11, 0, "'succeeded'", 4));
  link(confirmed, report('Report refusal or failure', 11, 1, "$json.status === 'rejected' ? 'cancelled' : 'failed'", 4), 1);
  return flow;
}

export function executorTemplate(address: string) {
  const { node, link, branch, http, flow } = graph('Trimtab · Test ledger executor');
  const webhook = node('Receive signed request', 'webhook', 2, 0, 0, {
    httpMethod: 'POST', path: WORKFLOW_WEBHOOK.slice('/webhook/'.length), authentication: 'headerAuth', responseMode: 'responseNode', options: {},
  });
  const probe = branch('Delivery check?', 1, 0, "$json.body.event === 'probe'");
  const respond = (label: string, x: number, y: number, responseBody: string, responseCode = 200) =>
    node(label, 'respondToWebhook', 1.4, x, y, { respondWith: 'json', responseBody, options: { responseCode } });
  link(webhook, probe);
  link(probe, respond('Echo challenge only', 2, -1, '={{ {challenge: $json.body.challenge} }}'));
  const valid = branch('Test write?', 2, 0,
    `$json.body.event === 'execute' && $json.body.type === '${WORKFLOW_WRITE}' && /^[a-f0-9-]{36}$/.test($json.body.actionId)`);
  const record = http('Record once by action ID', 3, 0, '=' + apiBase(address) + '/actions/{{ $json.body.actionId }}/test-receipt');
  link(probe, valid, 1);
  link(valid, record);
  link(valid, respond('Refuse other requests', 3, 1, '{}', 400), 1);
  link(record, respond('Return receipt', 4, 0, '={{ $json }}'));
  return flow;
}
