import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decisionRows, seqRanges, type AuditEntry } from '../src/index.ts';

let seq = 0;
const at = (minute: number) => new Date(Date.UTC(2026, 10, 25, 9, minute)).toISOString();
function entry(eventType: string, action: string, payload: Record<string, unknown>, minute = 0): AuditEntry {
  seq++;
  return {
    seq,
    id: `e${seq}`,
    occurredAt: at(minute),
    actor: { type: 'system', id: 'test' },
    eventType,
    subject: { type: 'action', id: action },
    caseId: null,
    policyVersion: 'p@1',
    payload,
    prevHash: '0'.repeat(64),
    hash: String(seq).padStart(64, '0'),
  } as AuditEntry;
}

test('decisions are counted per tier and type, each count naming the audit entries behind it', () => {
  seq = 0;
  const entries = [
    // a: allowed on its own
    entry('action.proposed', 'a', { type: 'ticket.create' }),
    entry('action.evaluated', 'a', { tier: 'T1', decision: 'allow', limitedBy: null }),
    // b: waited, approved unchanged after 10 minutes
    entry('action.proposed', 'b', { type: 'mail.send' }),
    entry('action.evaluated', 'b', { tier: 'T2', decision: 'queue', limitedBy: null }),
    entry('action.approved', 'b', {}, 10),
    // c: waited, amended, approved after 30 minutes
    entry('action.proposed', 'c', { type: 'mail.send' }),
    entry('action.evaluated', 'c', { tier: 'T2', decision: 'queue', limitedBy: null }),
    entry('action.amended', 'c', {}, 5),
    entry('action.approved', 'c', {}, 30),
    // d: held by a budget, rejected
    entry('action.proposed', 'd', { type: 'mail.send' }),
    entry('action.evaluated', 'd', { tier: 'T2', decision: 'queue', limitedBy: 'budget' }),
    entry('action.rejected', 'd', {}, 20),
    // A decision on an action proposed before the period isn't counted.
    entry('action.approved', 'old', {}),
  ];
  const { decisions, limits } = decisionRows(entries);
  assert.deepEqual(
    decisions.map((row) => [row.tier, row.type, row.proposed.value, row.automatic.value, row.waited.value, row.approvedUnchanged.value, row.amended.value, row.rejected.value]),
    [
      ['T1', 'ticket.create', 1, 1, 0, 0, 0, 0],
      ['T2', 'mail.send', 3, 0, 3, 1, 1, 1],
    ],
  );
  const mail = decisions[1];
  assert.deepEqual(mail?.proposed.seqs, [3, 6, 10]);
  assert.deepEqual(mail?.approvedUnchanged.seqs, [5]);
  assert.deepEqual(mail?.amended.seqs, [8]);
  assert.equal(mail?.medianMinutesToDecision, 20);
  assert.deepEqual(limits, [{ limitedBy: 'budget', count: { value: 1, seqs: [11] } }]);
});

test('audit entry numbers print as folded runs', () => {
  assert.equal(seqRanges([12, 3, 5, 6, 7, 8, 9, 5]), '#3, #5–9, #12');
  assert.equal(seqRanges([]), '');
});
