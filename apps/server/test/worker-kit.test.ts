import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiClient, useTestApp } from './helpers.ts';

const context = useTestApp({ runBackgroundJobs: false });
const api = apiClient(context);
const ticket = { title: 'Export a training plan', externalRef: 'fitness:42' };

function worker(token: string, expected: string) {
  const headers = { authorization: 'Bearer ' + token, 'x-trimtab-worker': expected };
  const post = (url: string, payload: Record<string, unknown>) =>
    context.app.inject({ method: 'POST', url: '/api' + url, headers, payload });
  return {
    check: () => context.app.inject({ url: '/api/external-runs/capabilities', headers }),
    open: () => post('/cases', ticket),
    claim: (id: string, step: string, executionId: string, workflowId?: string) =>
      post('/cases/' + id + '/external-claims', { executionId, workflowId, step, requestRevision: 1, attempt: 1 }),
    report: (id: string, executionId: string, status: string, sequence = 2, workflowId?: string) =>
      post('/cases/' + id + '/external-runs', { executionId, sequence, status, attempt: 1,
        ...(workflowId && { details: { workflowId } }) }),
    propose: (id: string, run: string, changes = {}) =>
      post('/actions', api.actionBody(id, { externalRunId: run, proposalKey: 'send-export', ...changes })),
  };
}

test('checking a worker credential creates no work and a mismatched credential cannot open a case', async () => {
  const token = await api.registerAgent('trainer');
  for (const expected of ['default/other', 'other/trainer', 'trainer']) {
    const wrong = worker(token, expected);
    assert.equal((await wrong.check()).statusCode, 403);
    assert.equal((await wrong.open()).statusCode, 403);
  }
  const check = await worker(token, 'default/trainer').check();
  assert.equal(check.statusCode, 200);
  assert.equal(check.json().reporterId, 'trainer');
  assert.equal(check.json().proposalKeys, 1);
  assert.deepEqual(await context.services.cases.list(), []);
});

test('two n8n workflows and a direct worker contribute to one ticket with one grant and one write per step', async () => {
  const [intake, review, direct] = await Promise.all(['intake', 'review', 'writer'].map(async name =>
    worker(await api.registerAgent(name), 'default/' + name)));
  assert.ok(intake && review && direct);
  const opened = await Promise.all([intake.open(), review.open(), direct.open()]);
  assert.deepEqual(opened.map(r => r.statusCode).sort(), [200, 200, 201]);
  const id = opened[0].json().id;
  assert.ok(id && opened.every(response => response.json().id === id));
  for (const [client, step, execution, workflow] of [
    [intake, 'intake', 'n8n:100', 'workflowA'], [review, 'review', 'n8n:101', 'workflowB'],
  ] as const) {
    const start = await client.claim(id, step, execution, workflow);
    assert.equal(start.json().outcome, 'start');
    assert.equal((await client.claim(id, step, execution, workflow)).json().outcome, 'already_running');
    const finish = () => client.report(id, execution, 'succeeded', 2, workflow);
    assert.equal((await finish()).json().recorded, true);
    assert.equal((await finish()).json().recorded, false);
  }
  const grant = await direct.claim(id, 'delivery', 'local:42');
  const run = grant.json().externalRunId;
  assert.ok(run);
  const mismatched = await context.app.inject({
    method: 'POST', url: '/api/cases/' + id + '/external-runs',
    headers: { authorization: 'Bearer ' + await api.registerAgent('other') },
    payload: { executionId: 'other:42', attempt: 1, sequence: 1, status: 'running', externalRunId: run },
  });
  assert.equal(mismatched.statusCode, 409);
  assert.equal((await review.propose(id, run)).statusCode, 403);
  const copies = await Promise.all(Array.from({ length: 8 }, () => direct.propose(id, run)));
  const action = copies[0]?.json();
  assert.ok(action?.id, copies[0]?.body);
  assert.deepEqual(Object.keys(action).sort(), ['id', 'status']);
  assert.ok(copies.every(res => res.statusCode === 200 && res.json().id === action.id));
  assert.equal((await direct.propose(id, run, { reason: 'Different purpose' })).statusCode, 409);
  assert.equal((await direct.propose(id, run, { payload: { subject: 'Different', body: 'Changed' } })).statusCode, 409);
  assert.equal((await direct.propose(id, run, { externalRunId: undefined })).statusCode, 400);
  assert.equal((await direct.propose(id, run, { proposalKey: 'bad key' })).statusCode, 400);
  assert.equal((await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/approve', payload: { revision: 1 } }, 'approver')).statusCode, 200);
  assert.equal((await context.services.execution.runOnce())?.status, 'executed');
  assert.equal((await direct.report(id, 'local:42', 'succeeded')).statusCode, 200);
  assert.deepEqual((await direct.propose(id, run)).json(), { id: action.id, status: 'executed' });
  assert.equal((await direct.propose(id, run, { proposalKey: 'another-write' })).statusCode, 409);
  assert.equal((await direct.claim(id, 'delivery', 'local:43')).json().outcome, 'needs_reconciliation');
  assert.equal(await context.services.execution.runOnce(), null);
  const { events } = await context.services.cases.history(id);
  assert.deepEqual(events.filter(e => e.kind === 'external_run.reported' && e.status === 'running').map(e => e.actor.id),
    ['intake', 'review', 'writer']);
  assert.equal(events.filter(e => e.kind === 'action.proposed').length, 1);
  const audit = await api.auditEntries();
  for (const kind of ['action.proposed', 'action.evaluated', 'action.executed']) {
    assert.equal(audit.filter(event => event.eventType === kind).length, 1);
  }
  assert.doesNotMatch(JSON.stringify(audit), /send-export/);
  assert.equal((await api.verify()).ok, true);
});

test('a keyed replay preserves a human edit and a changed request cannot reuse the original key', async () => {
  const token = await api.registerAgent('writer');
  const caller = worker(token, 'default/writer');
  const { id } = (await caller.open()).json();
  const run = (await caller.claim(id, 'delivery', 'n8n:28', 'delivery')).json().externalRunId;
  const propose = () => caller.propose(id, run);
  const action = (await propose()).json();
  const amendment = await api.inject({ method: 'POST', url: '/api/actions/' + action.id + '/amend',
    payload: { payload: { subject: 'Approved text', body: 'Only shown to the reviewer' }, comment: 'Correct the wording' } }, 'approver');
  assert.equal(amendment.statusCode, 200, amendment.body);
  assert.deepEqual((await propose()).json(), action);
  assert.equal((await context.services.actions.get(action.id)).revision, 2);
  assert.equal((await caller.propose(id, run, { payload: amendment.json().payload })).statusCode, 409);
  const other = await caller.claim(id, 'second-step', 'n8n:29', 'delivery');
  const secondRun = other.json().externalRunId;
  const report = (externalRunId: string) => context.app.inject({
    method: 'POST', url: '/api/cases/' + id + '/external-runs', headers: { authorization: 'Bearer ' + token },
    payload: { executionId: 'n8n:29', attempt: 1, sequence: 2, status: 'waiting', details: { workflowId: 'delivery' }, externalRunId },
  });
  assert.equal((await report(run)).statusCode, 409);
  assert.equal((await report(secondRun)).json().recorded, true);
  const next = await caller.propose(id, secondRun);
  assert.equal(next.statusCode, 200);
  assert.notEqual(next.json().id, action.id);
});
