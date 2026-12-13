import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acceptsExternalReport, ConflictError, stepClaimOutcome, type ExternalRun, type ExternalRunReport } from '@trimtab/core';

const start: ExternalRunReport = { executionId: 'n8n:12', attempt: 1, sequence: 1, status: 'running' };
const running: ExternalRun = {
  ...start, id: 'one', caseId: 'example', reporterId: 'workflow', reportedAgent: null, stage: null, skipReason: null,
  actionIds: [], verificationIds: [],
  startedAt: '2026-12-13T10:00:00Z', lastConfirmedAt: '2026-12-13T10:00:00Z',
};

test('only a confirmed merge completes a revision, even if the worker has yet to confirm its outcome', () => {
  const previous = { requestRevision: 2, merged: false, hasUnresolvedAction: true };
  assert.equal(stepClaimOutcome(1), 'start');
  for (const status of ['running', 'waiting', 'failed', 'cancelled', 'skipped', 'succeeded'] as const) {
    const pending = { ...previous, status };
    const merged = { ...pending, merged: true };
    assert.equal(stepClaimOutcome(2, pending), ['running', 'waiting'].includes(status) ? 'already_running' : 'needs_reconciliation');
    assert.equal(stepClaimOutcome(3, pending), 'needs_reconciliation');
    assert.equal(stepClaimOutcome(2, merged), 'already_completed');
    assert.equal(stepClaimOutcome(1, merged), 'needs_reconciliation');
    assert.equal(stepClaimOutcome(3, merged), 'start');
  }
});

test('advancing a stopped request requires a new revision and no outstanding effect', () => {
  for (const status of ['failed', 'cancelled'] as const) {
    const stopped = { requestRevision: 1, status, merged: false, hasUnresolvedAction: false };
    assert.equal(stepClaimOutcome(1, stopped), 'needs_reconciliation');
    assert.equal(stepClaimOutcome(2, stopped), 'start');
    assert.equal(stepClaimOutcome(2, { ...stopped, hasUnresolvedAction: true }), 'needs_reconciliation');
  }
});

test('only a start or a skip can open an attempt and later reports cannot invent a start', () => {
  assert.equal(acceptsExternalReport(undefined, start), true);
  assert.equal(acceptsExternalReport(undefined, { ...start, status: 'skipped', skipReason: 'already_completed' }), true);
  assert.throws(() => acceptsExternalReport(undefined, { ...start, status: 'waiting' }), ConflictError);
  assert.throws(() => acceptsExternalReport(undefined, { ...start, sequence: 2 }), ConflictError);
  assert.throws(() => acceptsExternalReport(running, { ...start, attempt: 2 }), ConflictError);
});

test('a later snapshot can confirm the same stage, wait or resume while stale reports do nothing', () => {
  assert.equal(acceptsExternalReport(running, start), false);
  assert.throws(() => acceptsExternalReport(running, { ...start, stage: 'Editing' }), ConflictError);
  assert.equal(acceptsExternalReport(running, { ...start, sequence: 2 }), true);
  const waiting = { ...running, status: 'waiting' as const, sequence: 3 };
  assert.equal(acceptsExternalReport(running, { ...start, sequence: 3, status: 'waiting' }), true);
  assert.equal(acceptsExternalReport(waiting, start), false);
  assert.equal(acceptsExternalReport(waiting, { ...start, sequence: 4 }), true);
});

test('terminal reports seal their attempt and allow another attempt without reopening the old one', () => {
  for (const status of ['succeeded', 'failed', 'cancelled', 'skipped'] as const) {
    const finished = { ...running, sequence: 2, status, skipReason: status === 'skipped' ? 'already_completed' : null };
    assert.equal(acceptsExternalReport(finished, start), false);
    assert.throws(() => acceptsExternalReport(finished, { ...start, sequence: 3 }), ConflictError);
    assert.equal(acceptsExternalReport(finished, { ...start, attempt: 2 }), true);
    assert.equal(acceptsExternalReport({ ...running, attempt: 2 }, start), false);
  }
});
