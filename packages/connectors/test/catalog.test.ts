import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action } from '@trimtab/core';
import { ConnectorCatalog, defaultCatalog, OutboxConnector, type Connector } from '../src/index.ts';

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
  catalog.validate({ type: 'pr.merge', target: { repo: 'app', pr: 17 }, payload: {} });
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
  const context = { recordInOutbox: async (summary: string) => void recorded.push(summary) };
  const outbox: Connector = new OutboxConnector();
  const action = (type: string, target: object, payload: object) => ({ type, target, payload }) as unknown as Action;

  assert.deepEqual(await outbox.execute(action('mail.send', { to: 'c@example.com' }, { subject: 'Hi', body: '…' }), context), {
    simulated: true,
    outbox: 'Mail to c@example.com: Hi',
  });
  assert.deepEqual(await outbox.execute(action('mail.read', { mailbox: 'support', messageId: '1' }, {}), context), {
    simulated: true,
    note: 'Read-only: nothing changed.',
  });
  assert.deepEqual(recorded, ['Mail to c@example.com: Hi']);
});
