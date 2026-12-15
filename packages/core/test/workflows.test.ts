import assert from 'node:assert/strict';
import { test } from 'node:test';
import { selectedFields, stepCoverage, suggestStepRole, ValidationError, workflowInput } from '../src/index.ts';

test('step suggestions use explicit node operations and leave ambiguous reads unclassified', () => {
  assert.equal(suggestStepRole('n8n-nodes-base.scheduleTrigger'), 'trigger');
  assert.equal(suggestStepRole('n8n-nodes-base.executeWorkflow'), 'worker');
  assert.equal(suggestStepRole('n8n-nodes-base.clickUp', 'update'), 'write');
  assert.equal(suggestStepRole('n8n-nodes-base.httpRequest', undefined, 'patch'), 'write');
  assert.equal(suggestStepRole('n8n-nodes-base.httpRequest', undefined, '={{ $json.method }}'), 'other');
  assert.equal(suggestStepRole('n8n-nodes-base.github', 'getAll'), 'other');
});

test('coverage never skips an evidence requirement or survives deactivation', () => {
  assert.equal(stepCoverage(false, true, true, true), 'unverified');
  assert.equal(stepCoverage(true, false, true, true), 'unverified');
  assert.equal(stepCoverage(true, true, false, true), 'observed');
  assert.equal(stepCoverage(true, true, true, false), 'controllable');
  assert.equal(stepCoverage(true, true, true, true), 'policy-enforced');
});

const mapping = { name: 'Invoice intake', reporterId: 'invoices', reference: 'number', title: 'label',
  source: 'link', fields: ['region'], write: { step: 'Post invoice', amount: 'total', revision: 'revision', threshold: 100, timeoutMinutes: 5 } };
const sample = { number: 'INV-42', label: 'Supplies', link: 'https://example.org/i', region: 'West',
  total: '125.25', revision: '1', privateNote: 'Do not send' };

test('the preview keeps only selected fields and parses exact decimal values and revision numbers', () => {
  assert.deepEqual(selectedFields(mapping), ['number', 'label', 'link', 'region', 'revision', 'total']);
  assert.deepEqual(workflowInput(mapping, sample), { reference: 'INV-42', title: 'Supplies', url: sample.link,
    fields: { region: 'West' }, amount: 125.25, revision: 1 });
});

test('missing keys, unsafe fields and ambiguous amounts or revisions are refused before storage', () => {
  for (const patch of [{ number: false }, { number: ' INV-42' }, { number: '' }, { number: 1.2 }, { label: 'Bearer sensitive' },
    { link: 'http://example.org/i' }, { link: 'https://example.org/i?key=x' }, { total: -1 }, { total: '12.125' },
    { revision: '1e1' }, { revision: 0 }, { revision: 2147483648 }, { region: 'alex@example.org' }, { region: { unsafe: 1 } }]) {
    assert.throws(() => workflowInput(mapping, { ...sample, ...patch }), ValidationError);
  }
  for (const field of ['constructor', 'apiKey', 'secret', 'authorization', 'phone', 'a " b']) {
    assert.throws(() => workflowInput({ ...mapping, fields: [field] }, { ...sample, [field]: 'hidden' }), ValidationError);
  }
});
