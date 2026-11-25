import assert from 'node:assert/strict';
import { test } from 'node:test';
import { anchorFileFor } from '../src/config.ts';

test('each tenant anchors to a file of its own beside the configured one; the default tenant keeps that one', () => {
  assert.equal(anchorFileFor('data/audit-anchors.jsonl', 'default'), 'data/audit-anchors.jsonl');
  assert.equal(anchorFileFor('data/audit-anchors.jsonl', 'acme'), 'data/audit-anchors.acme.jsonl');
  // A dot in a directory name is not an extension.
  assert.equal(anchorFileFor('C:\\data.d\\anchors', 'acme'), 'C:\\data.d\\anchors.acme');
});
