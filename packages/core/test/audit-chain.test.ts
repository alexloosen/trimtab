import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHAIN_START, GENESIS_HASH, sealEntry, verifyChain, type AuditEntry } from '../src/index.ts';

function buildChain(length: number): AuditEntry[] {
  const entries: AuditEntry[] = [];
  let prevHash = GENESIS_HASH;
  for (let seq = 1; seq <= length; seq += 1) {
    const entry = sealEntry(
      {
        seq,
        id: `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`,
        occurredAt: new Date(Date.UTC(2026, 10, 24, 12, 0, seq)).toISOString(),
        actor: { type: 'agent', id: 'intake' },
        eventType: 'action.proposed',
        subject: { type: 'action', id: `action-${seq}` },
        caseId: null,
        policyVersion: null,
        payload: { n: seq, nested: { b: 2, a: 1 } },
      },
      prevHash,
    );
    entries.push(entry);
    prevHash = entry.hash;
  }
  return entries;
}

test('an untouched chain verifies', () => {
  const result = verifyChain(buildChain(5));
  assert.equal(result.ok, true);
  assert.equal(result.checked, 5);
});

test('an empty chain verifies', () => {
  assert.deepEqual(verifyChain([]), { ok: true, checked: 0, cursor: CHAIN_START });
});

test('verifying in batches gives the same result as verifying at once', () => {
  const chain = buildChain(6);
  const first = verifyChain(chain.slice(0, 4));
  assert.ok(first.ok);
  const second = verifyChain(chain.slice(4), first.cursor);
  assert.ok(second.ok);
  assert.deepEqual(second.cursor, { nextSeq: 7, prevHash: chain[5]?.hash });
});

test('a changed payload is detected at that entry', () => {
  const chain = buildChain(4);
  chain[2] = { ...chain[2]!, payload: { n: 999 } };
  assert.deepEqual(verifyChain(chain), { ok: false, checked: 2, seq: 3, reason: 'content does not match its hash' });
});

test('a changed actor is detected', () => {
  const chain = buildChain(3);
  chain[0] = { ...chain[0]!, actor: { type: 'human', id: 'someone-else' } };
  const result = verifyChain(chain);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.seq, 1);
});

test('a removed entry is detected as a gap', () => {
  const chain = buildChain(4);
  chain.splice(1, 1);
  const result = verifyChain(chain);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.reason, 'expected entry 2, found 3');
});

test('a removed and renumbered entry is detected by the broken link', () => {
  const chain = buildChain(4);
  chain.splice(1, 1);
  const renumbered = chain.map((entry, i) => ({ ...entry, seq: i + 1 }));
  const result = verifyChain(renumbered);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.seq, 2);
});

test('an entry rehashed after a change still breaks the link of the next one', () => {
  const chain = buildChain(3);
  const forged = sealEntry({ ...chain[1]!, payload: { forged: true } }, chain[1]!.prevHash);
  chain[1] = forged;
  const result = verifyChain(chain);
  assert.equal(result.ok, false);
  assert.equal(!result.ok && result.seq, 3);
  assert.equal(!result.ok && result.reason, 'does not link to the previous entry');
});
