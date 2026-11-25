import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fieldsAsText, fieldsOf } from '../src/index.ts';

test('short values stay after their name; multi-line text and structures become blocks', () => {
  assert.deepEqual(
    fieldsOf({ taskId: '86c1abcd', assign: true, draft: null, tags: ['agent-checked', 'bug'], comment: 'Line one\nLine two', nested: { a: 1 } }),
    [
      { name: 'taskId', text: '86c1abcd', block: false },
      { name: 'assign', text: 'true', block: false },
      { name: 'draft', text: 'null', block: false },
      { name: 'tags', text: 'agent-checked, bug', block: false },
      { name: 'comment', text: 'Line one\nLine two', block: true },
      { name: 'nested', text: '{\n  "a": 1\n}', block: true },
    ],
  );
});

test('a long single line is a block too, and an empty list says so', () => {
  const [long, empty] = fieldsOf({ reason: 'x'.repeat(101), threads: [] });
  assert.equal(long?.block, true);
  assert.deepEqual(empty, { name: 'threads', text: '(none)', block: false });
});

test('as text, a Markdown comment reads as written, indented under its name', () => {
  assert.equal(
    fieldsAsText({ kind: 'feature', comment: '🤖 Agent review\n\n**Already covered:** the dash exists.' }),
    'kind: feature\ncomment:\n    🤖 Agent review\n\n    **Already covered:** the dash exists.',
  );
});
