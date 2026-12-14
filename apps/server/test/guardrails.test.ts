import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Action, AuditEntry } from '@trimtab/core';
import { parsePolicy } from '@trimtab/policy';
import { createServices } from '../src/services/index.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';

const GUARDRAILS_POLICY_YAML = `
id: guardrails-test
tiers:
  T0: allow
  T1: allow
  T2: queue
  T3: queue
fallback:
  tier: T2
  reason: Default fallback
agents:
  implementer:
    may:
      - mail.send
      - pr.comment
      - pr.open
  trimtab:
    may:
      - policy.change
rules:
  - match: policy.change
    tier: T3
    decision: queue
    reason: Policy changes need four-eyes approval.
  - match: policy.change.undo
    tier: T3
    decision: queue
    reason: Policy undo needs four-eyes approval.
  - match: pr.comment
    tier: T1
    decision: allow
    reason: PR comments normally run automatically.
  - match: mail.send
    tier: T2
    decision: queue
    reason: Outbound email waits for approval.
guardrails:
  secrets: deny
  pii: escalate
  customPatterns:
    - name: internal_customer_code
      kind: pii
      pattern: "CUST-[0-9]{6}"
`;

const context = useTestApp({
  policy: fixedPolicy(parsePolicy(GUARDRAILS_POLICY_YAML)),
});
const api = apiClient(context);

test('leaked secrets in outbound actions are denied before execution and never stored in Postgres or audit_entries', async () => {
  const token = await api.registerAgent('implementer');
  const openCase = await api.openCase('Guardrail secret leak test');
  const leakedKey = 'ghp_1234567890abcdefghijklmnopqrstuvwxyzABCD';

  // Even a T1 allow action (pr.comment) is denied immediately when it contains a GitHub token!
  const res = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        caseId: openCase.id,
        type: 'pr.comment',
        target: { repo: 'acme/app', pr: 12 },
        payload: { body: `Debug output: token=${leakedKey}` },
        reason: 'Post debug info on PR.',
      },
    },
    'anonymous',
  );
  assert.equal(res.statusCode, 201, res.body);
  const action = res.json<Action>();
  assert.equal(action.status, 'rejected');
  assert.equal(action.riskTier, 'T3');
  assert.match(action.riskReason ?? '', /Blocked by payload guardrail: github_token in payload\.body/);

  // Critical security invariant: raw leaked secret must NEVER appear in the stored action or audit log!
  assert.equal(JSON.stringify(action).includes(leakedKey), false, 'raw secret must be redacted from action');
  const auditRes = await api.inject({ method: 'GET', url: '/api/audit' }, 'auditor');
  assert.equal(auditRes.body.includes(leakedKey), false, 'raw secret must never appear in audit_entries');
  const entries = auditRes.json<{ entries: AuditEntry[] }>().entries;
  const evaluated = entries.find((e) => e.eventType === 'action.evaluated' && e.subject.id === action.id);
  assert.ok(evaluated);
  assert.equal(evaluated.payload.limitedBy, 'guardrail');
  assert.ok(Array.isArray(evaluated.payload.guardrailFindings));

  // Audit chain still verifies cleanly.
  const verify = await api.inject({ method: 'GET', url: '/api/audit/verify' }, 'auditor');
  assert.equal(verify.json<{ ok: boolean }>().ok, true);
});

test('a policy denial removes the denied personal values from the action, audit and replay', async () => {
  await api.registerAgent('implementer');
  const opened = await api.openCase();
  const policy = parsePolicy(GUARDRAILS_POLICY_YAML.replace('pii: escalate', 'pii: deny'));
  const services = createServices(context.pool, fixedPolicy(policy));
  const action = await services.actions.propose({
    caseId: opened.id, type: 'pr.comment', agentId: 'implementer', target: { repo: 'acme/app', pr: 15 },
    payload: { body: 'Check CUST-452871 and 4532-0151-1283-0366' },
    reason: 'Record a result for CUST-452871', compensation: { details: 'Apologize to CUST-452871' },
  });
  assert.equal(action.status, 'rejected');
  assert.match(action.reason, /Record a result for \[REDACTED/);
  assert.match(String(action.compensation?.details), /Apologize to \[REDACTED/);
  assert.doesNotMatch(JSON.stringify([action, await services.actions.get(action.id), await api.auditEntries()]), /CUST-452871|4532-0151/);
  assert.match(String(action.payload.body), /REDACTED/);
  assert.equal((await api.verify()).ok, true);
});

test('PII in an otherwise auto-allowed outbound action escalates to T3 queue and amend re-scans for secrets', async () => {
  const token = await api.registerAgent('implementer');
  const openCase = await api.openCase('Guardrail PII escalation test');

  // pr.comment is normally T1 allow, but an IBAN + custom customer code escalates it to T3 queue!
  const res = await api.inject(
    {
      method: 'POST',
      url: '/api/actions',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        caseId: openCase.id,
        type: 'pr.comment',
        target: { repo: 'acme/app', pr: 15 },
        payload: { body: 'Verified payment for CUST-123456 with IBAN DE89 3704 0044 0532 0130 00.' },
        reason: 'Share verification note.',
      },
    },
    'anonymous',
  );
  assert.equal(res.statusCode, 201, res.body);
  const action = res.json<Action>();
  assert.equal(action.status, 'queued');
  assert.equal(action.riskTier, 'T3');
  assert.match(action.riskReason ?? '', /Escalated to T3 by payload guardrail/);

  // Amending a queued action to inject a leaked OpenAI key is refused with 403!
  const amendRes = await api.inject(
    {
      method: 'POST',
      url: `/api/actions/${action.id}/amend`,
      payload: {
        payload: { body: 'Use key sk-proj-abcdefghijklmnopqrstuvwxyz123456 instead.' },
        comment: 'Accidentally pasted API key',
      },
    },
    'approver',
  );
  assert.equal(amendRes.statusCode, 403, amendRes.body);
  assert.match(amendRes.body, /Blocked by payload guardrail/);
});
