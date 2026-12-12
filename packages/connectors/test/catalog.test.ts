import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action } from '@trimtab/core';
import { actionType, ConnectorCatalog, defaultCatalog, OutboxConnector, type Connector, type ExecutionContext } from '../src/index.ts';

const catalog = defaultCatalog();

test('the default catalog covers the reference pipeline', () => {
  const types = catalog.specs().map((s) => s.type);
  for (const type of ['mail.read', 'mail.send', 'ticket.create', 'git.push', 'pr.open', 'pr.merge', 'deploy.production']) {
    assert.ok(types.includes(type), type);
  }
  assert.equal(catalog.connectorFor('mail.send').id, 'outbox');
});

test('valid proposals pass', () => {
  catalog.validate({ type: 'mail.send', target: { to: 'customer@example.com' }, payload: { subject: 'Hi', body: 'Hello' } });
  catalog.validate({ type: 'pr.merge', target: { repo: 'app', pr: 17, base: 'main', headSha: 'a'.repeat(40) }, payload: {} });
  catalog.validate({
    type: 'plan.propose',
    target: { case: 'TT-1' },
    payload: { summary: 'Minimal plan', plan: '1. Edit file.' },
  });
  catalog.validate({
    type: 'plan.propose',
    target: { case: 'TT-1' },
    payload: {
      summary: 'Structured plan',
      plan: 'Update auth guard and add test.',
      tasks: ['Update route guard', 'Add integration test'],
      plannedPaths: ['apps/server/src/routes/auth.ts', 'apps/server/test/auth.test.ts'],
      acceptanceCriteria: ['Unauthenticated requests return 401.'],
      assumptions: ['Session cookies stay HttpOnly.'],
      outOfScope: ['OAuth provider integration.'],
      guidelineChecks: [
        { guideline: 'Every route declares an auth guard', status: 'pass', note: 'Uses requireRole' },
        { guideline: 'No schema changes needed', status: 'na' },
      ],
    },
  });
  catalog.validate({
    type: 'plan.review',
    target: { case: 'TT-1', planRevision: 1, planActionId: '11111111-1111-4111-8111-111111111111' },
    payload: {
      verdict: 'changes_requested',
      summary: 'Missing migration test.',
      findings: ['Add rollback test for migration 032.'],
    },
  });
});

test('plan.propose and plan.review reject invalid structured fields', () => {
  assert.throws(
    () =>
      catalog.validate({
        type: 'plan.propose',
        target: { case: 'TT-1' },
        payload: {
          summary: 'Bad check',
          plan: 'Details.',
          guidelineChecks: [{ guideline: 'Layer rule', status: 'maybe' }],
        },
      }),
    /guidelineChecks/,
  );
  assert.throws(
    () =>
      catalog.validate({
        type: 'plan.review',
        target: { case: 'TT-1', planRevision: 1, planActionId: 'not-a-uuid' },
        payload: { verdict: 'approve', summary: 'Looks good.' },
      }),
    /planActionId/,
  );
});

test('unknown types and malformed targets or payloads are rejected with every problem named', () => {
  assert.throws(() => catalog.validate({ type: 'mail.fax', target: {}, payload: {} }), /Unknown action type mail\.fax\. Known types: .*mail\.send/);
  assert.throws(
    () => catalog.validate({ type: 'mail.send', target: { to: 'not-an-address', cc: 'x' }, payload: { subject: '' } }),
    (error: Error) =>
      error.name === 'ValidationError' &&
      /target\.to must match pattern/.test(error.message) &&
      /target has an unknown field "cc"/.test(error.message) &&
      /payload must have required property 'body'/.test(error.message) &&
      /payload\.subject must NOT have fewer than 1 characters/.test(error.message),
  );
  assert.throws(() => catalog.validate({ type: 'deploy.production', target: { app: 'x', environment: 'staging' }, payload: { version: '1' } }), /environment/);
});

test('two connectors may not offer the same action type', () => {
  assert.throws(() => new ConnectorCatalog([new OutboxConnector(), new OutboxConnector()]), /offered by both outbox and outbox/);
});

test('the outbox records effects and leaves reads alone', async () => {
  const recorded: string[] = [];
  const context: ExecutionContext = {
    case: { id: 'case-1', reference: 'TT-1', messages: async () => [] },
    recordInOutbox: async (summary) => void recorded.push(summary),
    recordSentMessage: async () => assert.fail('the outbox never sends'),
    recordPullRequest: async () => assert.fail('the outbox opens no pull requests'),
  };
  const outbox: Connector = new OutboxConnector();
  const action = (type: string, target: object, payload: object) => ({ type, target, payload }) as unknown as Action;

  assert.deepEqual(await outbox.execute(action('mail.send', { to: 'c@example.com' }, { subject: 'Hi', body: '…' }), context), {
    simulated: true,
    summary: 'Mail to c@example.com: Hi',
  });
  assert.deepEqual(await outbox.execute(action('mail.read', { mailbox: 'support', messageId: '1' }, {}), context), {
    simulated: true,
    summary: 'Read-only: nothing changed.',
  });
  assert.deepEqual(recorded, ['Mail to c@example.com: Hi']);
});

test('real connectors take over their types; the outbox simulates the rest', () => {
  const real: Connector = { id: 'real-mail', describe: () => ({ name: 'Test', real: true, details: [] }), actionTypes: [actionType('mail.send')], execute: async () => ({ summary: 'sent' }) };
  const layered = defaultCatalog([real]);
  assert.equal(layered.connectorFor('mail.send').id, 'real-mail');
  assert.equal(layered.connectorFor('ticket.create').id, 'outbox');
  const originals = (c: typeof catalog) => c.specs().map((s) => s.type).filter((type) => !type.endsWith('.undo'));
  assert.deepEqual(originals(layered), originals(catalog), 'the set of types stays the same');
  assert.equal(layered.canUndo('mail.send'), false, 'the real connector has no compensation for it');
  assert.equal(layered.canUndo('ticket.create'), true, 'the outbox undoes what it simulated');
});
