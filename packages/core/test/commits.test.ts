import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commitsIn, shortSha } from '../src/index.ts';

const SHA = 'a'.repeat(40);

test("an action's commits are read from its result, with the result's repository where an entry names none", () => {
  const commits = commitsIn({
    summary: 'Pushed',
    repo: 'acme/app',
    commits: [
      { sha: SHA, subject: 'Add export', author: 'implementer', committedAt: '2026-11-26T10:00:00+01:00', url: `https://github.com/acme/app/commit/${SHA}` },
      { repo: 'acme/other', sha: 'b'.repeat(40) },
    ],
  });
  assert.deepEqual(commits, [
    { repo: 'acme/app', sha: SHA, subject: 'Add export', author: 'implementer', committedAt: '2026-11-26T10:00:00+01:00', url: `https://github.com/acme/app/commit/${SHA}` },
    { repo: 'acme/other', sha: 'b'.repeat(40), subject: '', author: null, committedAt: null, url: null },
  ]);
  assert.equal(shortSha(SHA), 'aaaaaaa');
});

test('entries that are not commits are left out, and only web addresses become links', () => {
  const commits = commitsIn({
    repo: 'acme/app',
    commits: ['abc', { sha: 'not-a-sha' }, { sha: SHA, url: 'javascript:alert(1)', committedAt: 'yesterday' }],
  });
  assert.deepEqual(commits.map((c) => [c.sha, c.url, c.committedAt]), [[SHA, null, null]]);
  assert.deepEqual(commitsIn({ summary: 'No commits' }), []);
  assert.deepEqual(commitsIn(null), []);
});
