import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ACTION_STATUSES, assertTransition, canTransition, InvalidTransitionError, isTerminal } from '../src/index.ts';

test('the normal path from proposal to execution is allowed', () => {
  assert.ok(canTransition('proposed', 'queued'));
  assert.ok(canTransition('queued', 'approved'));
  assert.ok(canTransition('approved', 'executing'));
  assert.ok(canTransition('executing', 'executed'));
  assert.ok(canTransition('executed', 'compensated'));
});

test('an action cannot skip approval', () => {
  assert.ok(!canTransition('proposed', 'executing'));
  assert.ok(!canTransition('queued', 'executed'));
  assert.throws(() => assertTransition('queued', 'executing'), InvalidTransitionError);
});

test('terminal states have no way out', () => {
  const terminal = ACTION_STATUSES.filter(isTerminal);
  assert.deepEqual(terminal, ['rejected', 'failed', 'compensated']);
  for (const from of terminal) {
    for (const to of ACTION_STATUSES) assert.ok(!canTransition(from, to), `${from} → ${to}`);
  }
});
