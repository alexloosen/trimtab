import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeRepoPaths } from '../src/domain.ts';

test('normalizeRepoPaths cleans separators, leading prefixes, whitespace, and duplicates', () => {
  assert.deepEqual(
    normalizeRepoPaths([
      ' src\\app.ts ',
      './docs/guide.md',
      '/packages/db/migrations/032.sql',
      'src/app.ts',
      '',
      '   ',
      '././README.md',
    ]),
    ['src/app.ts', 'docs/guide.md', 'packages/db/migrations/032.sql', 'README.md'],
  );
});
