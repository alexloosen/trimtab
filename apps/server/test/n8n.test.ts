import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { defaultCatalog, N8nConnector, signN8nBody, type N8nSettings } from '@trimtab/connectors';
import { ValidationError, type JsonObject } from '@trimtab/core';
import { parsePolicy } from '@trimtab/policy';
import Fastify, { type FastifyInstance } from 'fastify';
import { loadN8nSettings } from '../src/n8n-config.ts';
import { createServices, type Services } from '../src/services/index.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const SECRET = 'shared-with-the-workflows';

/** A stand-in for n8n: records every call, checks its signature, and answers as a workflow would. */
let fake: FastifyInstance;
let baseUrl: string;
const calls: { path: string; body: JsonObject; signed: boolean; token: string | undefined }[] = [];
let failNext = false;

before(async () => {
  fake = Fastify();
  fake.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body));
  fake.post('/*', async (request, reply) => {
    const raw = String(request.body);
    const body = JSON.parse(raw) as JsonObject;
    const token = request.headers['x-trimtab-token'];
    calls.push({ path: request.url, body, signed: request.headers['x-trimtab-signature'] === signN8nBody(SECRET, raw), token: typeof token === 'string' ? token : undefined });
    if (failNext) {
      failNext = false;
      return reply.code(500).send('ClickUp said no');
    }
    if (request.url === '/webhook/ticket-move') return { summary: `Moved ${String((body.target as JsonObject).ticket)}`, list: 'Done' };
    return {};
  });
  await fake.listen({ port: 0, host: '127.0.0.1' });
  const address = fake.server.address();
  baseUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
after(() => fake.close());

const SETTINGS = (): N8nSettings => ({
  baseUrl,
  secret: SECRET,
  token: 'for-n8n-header-auth',
  types: [
    {
      type: 'ticket.move',
      description: 'Move a ticket to another list.',
      target: { type: 'object', properties: { ticket: { type: 'string' } }, required: ['ticket'], additionalProperties: false },
      payload: { type: 'object', properties: { list: { type: 'string' } }, required: ['list'], additionalProperties: false },
      webhook: '/webhook/ticket-move',
      undo: '/webhook/ticket-move-undo',
    },
  ],
});

// Moving a ticket waits for a person; undoing runs on its own.
const POLICY = parsePolicy(`
id: n8n-test
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unknown. }
rules:
  - { match: "**.undo", tier: T1, reason: Undoes an internal action. }
  - { match: ticket.move, tier: T2, reason: The team sees it move. }
`);

let services: Services;
let connector: N8nConnector;
let caseId: string;
beforeEach(async () => {
  calls.length = 0;
  connector = new N8nConnector(SETTINGS());
  services = createServices(context.pool, fixedPolicy(POLICY), {
    catalog: defaultCatalog([connector]),
    callbacks: { sender: connector, pollMs: 1000, onError: (error) => assert.fail(String(error)) },
  });
  await api.registerAgent('pipeline');
  caseId = (await api.openCase()).id;
});

const move = (extra: Record<string, unknown> = {}) =>
  services.actions.propose({
    caseId,
    agentId: 'pipeline',
    type: 'ticket.move',
    target: { ticket: 'CU-42' },
    payload: { list: 'Done' },
    reason: 'The fix is merged.',
    ...extra,
  });
const approver = { type: 'human' as const, id: 'approver' };

test('an approved action calls its workflow, signed and with the action id; the answer is the result', async () => {
  const action = await move();
  assert.equal(action.status, 'queued');
  await services.actions.decide(action.id, { approve: true, by: approver });
  await services.execution.drain();
  const done = await services.actions.get(action.id);
  assert.equal(done.status, 'executed');
  assert.deepEqual(done.execution?.result, { summary: 'Moved CU-42', list: 'Done' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.path, '/webhook/ticket-move');
  assert.equal(calls[0]?.signed, true);
  assert.equal(calls[0]?.token, 'for-n8n-header-auth', 'for n8n\'s own webhook authentication');
  assert.deepEqual(
    [calls[0]?.body.event, calls[0]?.body.actionId, calls[0]?.body.target, calls[0]?.body.payload],
    ['execute', action.id, { ticket: 'CU-42' }, { list: 'Done' }],
  );
  assert.deepEqual(calls[0]?.body.decision, { by: `${approver.type}:${approver.id}`, comment: null });
});

test("the approver's comment goes to the workflow, e.g. answers to the agent's open questions", async () => {
  const action = await move();
  await services.actions.decide(action.id, { approve: true, by: approver, comment: 'Yes, only for Servants.\nKeep the old speed.' });
  await services.execution.drain();
  assert.deepEqual(calls[0]?.body.decision, { by: `${approver.type}:${approver.id}`, comment: 'Yes, only for Servants.\nKeep the old speed.' });
});

test('when the workflow fails, the action fails with its answer', async () => {
  const action = await move();
  await services.actions.decide(action.id, { approve: true, by: approver });
  failNext = true;
  await services.execution.drain();
  const failed = await services.actions.get(action.id);
  assert.equal(failed.status, 'failed');
  assert.match(failed.execution?.error ?? '', /n8n answered 500 at \/webhook\/ticket-move: ClickUp said no/);
});

test('a type with an undo webhook can be undone; the undo workflow gets what the execution returned', async () => {
  assert.equal(services.actions.catalog.canUndo('ticket.move'), true);
  const action = await move();
  await services.actions.decide(action.id, { approve: true, by: approver });
  await services.execution.drain();
  const undo = await services.undo.undo(action.id, 'Moved too early.', approver);
  await services.execution.drain();
  assert.equal((await services.actions.get(undo.id)).status, 'executed');
  const call = calls.find((candidate) => candidate.path === '/webhook/ticket-move-undo');
  assert.deepEqual([call?.body.event, call?.body.actionId, call?.body.result], ['undo', action.id, { summary: 'Moved CU-42', list: 'Done' }]);
});

test('the tenant own types are validated like built-in ones', async () => {
  await assert.rejects(move({ payload: { list: 3 } }), (error) => error instanceof ValidationError && /payload.list must be string/.test(error.message));
});

test('a waiting workflow is called back once its action is carried out, or once it is rejected', async () => {
  // Like the server at start: the reader begins at the end of the log.
  await services.callbacks.runOnce();
  const resume = `${baseUrl}/webhook-waiting/run-1`;
  const executed = await move({ callbackUrl: resume });
  await services.actions.decide(executed.id, { approve: true, by: approver });
  await services.execution.drain();
  const rejected = await move({ callbackUrl: `${baseUrl}/webhook-waiting/run-2`, payload: { list: 'Archive' } });
  await services.actions.decide(rejected.id, { approve: false, by: approver, comment: 'Not yet.' });
  await services.callbacks.runOnce();

  const callbacks = calls.filter((call) => call.path.startsWith('/webhook-waiting/'));
  assert.deepEqual(
    callbacks.map((call) => [call.path, call.body.status, call.signed]),
    [
      ['/webhook-waiting/run-1', 'executed', true],
      ['/webhook-waiting/run-2', 'rejected', true],
    ],
  );
  assert.deepEqual(callbacks[0]?.body.result, { summary: 'Moved CU-42', list: 'Done' });
  assert.equal(callbacks[1]?.body.reason, 'Not yet.');
  // Each is reported once.
  await services.callbacks.runOnce();
  assert.equal(calls.filter((call) => call.path.startsWith('/webhook-waiting/')).length, 2);
  // The URL stays out of the action: it works like a key to the workflow run.
  assert.equal(JSON.stringify(await services.actions.get(executed.id)).includes('webhook-waiting'), false);
});

test('Trimtab calls back only the tenant own n8n, never an address a proposal names', async () => {
  await assert.rejects(move({ callbackUrl: 'http://169.254.169.254/latest/meta-data' }), /callbackUrl must be a resume URL/);
  const withoutN8n = createServices(context.pool, fixedPolicy(POLICY), { catalog: defaultCatalog([connector]) });
  await assert.rejects(
    withoutN8n.actions.propose({ caseId, agentId: 'pipeline', type: 'ticket.move', target: { ticket: 'CU-1' }, payload: { list: 'Done' }, reason: 'R.', callbackUrl: `${baseUrl}/webhook-waiting/x` }),
    /callbackUrl must be a resume URL/,
  );
  assert.throws(() => new N8nConnector({ ...SETTINGS(), types: [{ ...SETTINGS().types[0]!, webhook: 'http://elsewhere.test/hook' }] }), /is not on the n8n instance/);
});

test('the n8n file names the types; its secret is a reference to an environment variable', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'trimtab-n8n-'));
  try {
    const file = join(dir, 'n8n.yaml');
    const yaml = (secret: string) => `baseUrl: ${baseUrl}
secret: ${secret}
types:
  - type: ticket.tag
    description: Tag a ticket.
    target: { type: object, properties: { ticket: { type: string } }, required: [ticket] }
    payload: { type: object, properties: { tag: { type: string } }, required: [tag] }
    webhook: /webhook/ticket-tag
`;
    await writeFile(file, yaml('${N8N_SECRET}'));
    const settings = await loadN8nSettings(file, { N8N_SECRET: SECRET });
    assert.deepEqual([settings.secret, settings.token, settings.types.map((spec) => spec.type), settings.timeoutMs], [SECRET, undefined, ['ticket.tag'], 30_000]);
    await writeFile(file, yaml('${N8N_SECRET}') + 'token: ${N8N_TOKEN}\n');
    assert.equal((await loadN8nSettings(file, { N8N_SECRET: SECRET, N8N_TOKEN: 'abc' })).token, 'abc');
    await writeFile(file, yaml('${N8N_SECRET}') + 'token: written-down\n');
    await assert.rejects(loadN8nSettings(file, { N8N_SECRET: SECRET }), /token is a secret/);
    await assert.rejects(loadN8nSettings(file, {}), /refers to N8N_SECRET, which is not set/);
    await writeFile(file, yaml('written-down'));
    await assert.rejects(loadN8nSettings(file, {}), /secret is a secret; write it as \$\{VARIABLE\}/);
    await writeFile(file, yaml('${N8N_SECRET}').replace('type: ticket.tag', 'type: Tag'));
    await assert.rejects(loadN8nSettings(file, { N8N_SECRET: SECRET }), /is not an action type/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
