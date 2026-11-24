import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonicalize } from '../src/index.ts';

test('sorts object keys at every level and drops whitespace', () => {
  assert.equal(canonicalize({ b: 1, a: { d: [3, { z: true, y: null }], c: 'x' } }), '{"a":{"c":"x","d":[3,{"y":null,"z":true}]},"b":1}');
});

test('the same content in a different key order gives the same string', () => {
  assert.equal(canonicalize({ x: 1, y: 2 }), canonicalize({ y: 2, x: 1 }));
});

test('escapes strings like JSON', () => {
  assert.equal(canonicalize({ 'k"ey': 'line\nbreak ü' }), '{"k\\"ey":"line\\nbreak ü"}');
});

test('rejects values that are not plain JSON', () => {
  assert.throws(() => canonicalize({ a: undefined }), /\$\.a: undefined/);
  assert.throws(() => canonicalize({ a: Number.NaN }), /not valid JSON/);
  assert.throws(() => canonicalize({ a: new Date() }), /plain objects/);
  assert.throws(() => canonicalize(() => 1), /function/);
});
