import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SetupArea } from '../src/services/index.ts';
import { apiClient, useTestApp } from './helpers.ts';

const AREAS: SetupArea[] = [{ name: 'Inbound mail', state: 'off', detail: 'No mailbox', settings: ['TRIMTAB_IMAP_HOST'] }];
const context = useTestApp({ areas: AREAS });
const api = apiClient(context);

interface SetupView {
  connectors: { id: string; real: boolean; checkable: boolean; types: { type: string; policy: { tier: string } }[] }[];
  areas: SetupArea[];
}

test('everyone logged in sees which connector carries out each action type, and what is switched on', async () => {
  const response = await api.inject({ method: 'GET', url: '/api/setup' }, 'auditor');
  assert.equal(response.statusCode, 200, response.body);
  const setup = response.json<SetupView>();
  assert.deepEqual(
    setup.connectors.map((connector) => [connector.id, connector.real, connector.checkable]),
    [
      ['outbox', false, false],
      ['policy', true, false],
      ['worker-commands', true, false],
    ],
    'policy changes and authorized worker commands are internal even when the provider connectors are simulated',
  );
  const mail = setup.connectors[0]?.types.find((spec) => spec.type === 'mail.send');
  assert.equal(mail?.policy.tier, 'T2', 'rated by the active policy');
  assert.ok(!setup.connectors[0]?.types.some((spec) => spec.type.endsWith('.undo')), 'undo types show as their type\'s undo');
  assert.deepEqual(setup.areas, AREAS);
});

test('only admins test connections, and only of connectors that reach a system', async () => {
  assert.equal((await api.inject({ method: 'POST', url: '/api/connectors/outbox/check' }, 'approver')).statusCode, 403);
  assert.equal((await api.inject({ method: 'POST', url: '/api/connectors/outbox/check' }, 'admin')).statusCode, 400);
  assert.equal((await api.inject({ method: 'POST', url: '/api/connectors/jira/check' }, 'admin')).statusCode, 404);
});
