import assert from 'node:assert/strict';
import { test } from 'node:test';
import { diffLines } from '../src/index.ts';

const render = (before: string, after: string) =>
  diffLines(before, after)
    .map(({ kind, text }) => `${kind === 'same' ? ' ' : kind === 'added' ? '+' : '-'}${text}`)
    .join('\n');

test('identical texts have only unchanged lines', () => {
  assert.equal(render('a\nb\n', 'a\nb\n'), ' a\n b');
});

test('a changed line is a removal followed by its replacement', () => {
  assert.equal(render('tiers:\n  T2: queue\nrules: []\n', 'tiers:\n  T2: allow\nrules: []\n'), ' tiers:\n-  T2: queue\n+  T2: allow\n rules: []');
});

test('lines added and removed at either end', () => {
  assert.equal(render('b\nc', 'a\nb'), '+a\n b\n-c');
});

test('from and to an empty text', () => {
  assert.equal(render('', 'a\nb'), '+a\n+b');
  assert.equal(render('a', ''), '-a');
  assert.deepEqual(diffLines('', ''), []);
});

test('line endings do not count as a change', () => {
  assert.equal(render('a\r\nb\r\n', 'a\nb'), ' a\n b');
});

test('a block inserted above similar lines reads as one addition', () => {
  const before = 'rules:\n  - match: mail.send\n    tier: T2\n';
  const after = 'rules:\n  - match: mail.send\n    agent: clarifier\n    tier: T2\n  - match: mail.send\n    tier: T2\n';
  assert.equal(render(before, after), ' rules:\n+  - match: mail.send\n+    agent: clarifier\n+    tier: T2\n   - match: mail.send\n     tier: T2');
});
