import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restartService } from './restart-service.ts';

function windows(state: string, options: { locked?: boolean; disabled?: boolean; startCode?: number; stopCode?: number } = {}) {
  const { locked = false, disabled = false, startCode = 0, stopCode = 0 } = options;
  const calls: string[] = [];
  return {
    calls,
    run(checkOnly = false) {
      restartService({
        inspect: () => ({ state, account: '.\\operator', locked, disabled }),
        stop: () => { calls.push('stop'); return stopCode; },
        start: () => { calls.push('start'); return startCode; },
        waitFor: state => { calls.push('wait for ' + state); },
      }, checkOnly);
    },
  };
}

test('a locked service account leaves a running server alone and explains the lockout', () => {
  const service = windows('Running', { locked: true });
  assert.throws(() => service.run(), /operator.*locked out.*wait/i);
  assert.deepEqual(service.calls, []);
});

test('a stopped service starts once and a failed logon points to the service account', () => {
  const service = windows('Stopped', { startCode: 1069 });
  assert.throws(() => service.run(), error => {
    assert.ok(error instanceof Error);
    assert.match(error.message, /1069.*operator.*7038.*7041/);
    assert.doesNotMatch(error.message, /administrator/i);
    return true;
  });
  assert.deepEqual(service.calls, ['start']);
});

test('denied access and an unsuccessful stop never trigger another start', () => {
  const denied = windows('Stopped', { startCode: 5 });
  assert.throws(() => denied.run(), /administrator/i);
  const failed = windows('Running', { stopCode: 5 });
  assert.throws(() => failed.run(), /administrator/i);
  assert.deepEqual(failed.calls, ['stop']);
});

test('inspection is read-only and a restart waits until Windows reports running', () => {
  const service = windows('Running');
  service.run(true);
  assert.deepEqual(service.calls, []);
  service.run();
  assert.deepEqual(service.calls, ['stop', 'wait for Stopped', 'start', 'wait for Running']);
});

test('a disabled account or a pending transition prevents any service control command', () => {
  const disabled = windows('Running', { disabled: true });
  assert.throws(() => disabled.run(), /disabled/);
  assert.deepEqual(disabled.calls, []);
  const starting = windows('Start Pending');
  assert.throws(() => starting.run(), /Start Pending/);
  assert.deepEqual(starting.calls, []);
});
