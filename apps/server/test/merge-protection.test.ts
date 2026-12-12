import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mergeBlocker, parseMergeProtection } from '../src/services/merge-protection.ts';

const requirement = { checks: { tests: 42 }, reviewers: ['independent'] };
const head = 'a'.repeat(40);
const run = { id: 1, name: 'tests', status: 'completed', conclusion: 'success', head_sha: head, app: { id: 42 }, html_url: null };
const review = { id: 2, state: 'APPROVED', commit_id: head, user: { login: 'independent' }, submitted_at: '2026-12-10', body: '', html_url: '' };

test('only independent formal approvals and completed trusted checks for the exact commit count', () => {
  assert.equal(mergeBlocker(requirement, head, 'author', [run], [review]), null);
  for (const change of [{ status: 'queued' }, { conclusion: 'failure' }, { head_sha: undefined }, { head_sha: 'old' }, { app: { id: 7 } }]) {
    assert.ok(mergeBlocker(requirement, head, 'author', [{ ...run, ...change }], [review]));
  }
  for (const change of [{ state: 'COMMENTED' }, { commit_id: null }, { commit_id: 'old' }, { user: { login: 'other' } }, { submitted_at: null }]) {
    assert.ok(mergeBlocker(requirement, head, 'author', [run], [{ ...review, ...change }]));
  }
  assert.ok(mergeBlocker(requirement, head, 'independent', [run], [review]));
  assert.ok(mergeBlocker(requirement, head, 'author', [run], [review, { ...review, state: 'DISMISSED' }]));
  assert.ok(mergeBlocker(requirement, head, 'author', [run], [review, { ...review, user: { login: 'other' }, state: 'CHANGES_REQUESTED' }]));
});

test('invalid protected repository settings fail closed', () => {
  for (const value of ['invalid', '[]', '{"a/b":{}}', '{"a/b":{"checks":{},"reviewers":["a"]}}']) {
    assert.throws(() => parseMergeProtection(value), /TRIMTAB_PROTECTED_MERGES/);
  }
  assert.equal(parseMergeProtection(JSON.stringify({ 'ACME/App': requirement })).get('acme/app')?.checks.tests, 42);
});
