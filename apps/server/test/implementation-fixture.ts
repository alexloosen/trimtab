import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { TestContext } from 'node:test';
import { defaultCatalog, N8nConnector, signN8nBody } from '@trimtab/connectors';
import { parsePolicy } from '@trimtab/policy';
import { fixedPolicy } from './helpers.ts';

export const ticket = {
  externalRef: 'clickup:43', source: 'clickup', title: 'Date filter', url: 'https://example.org/t/43',
};
export const change = {
  repo: 'example/fitness', branch: 'agent/43-filter--request-3', taskId: '43', commit: 'a'.repeat(40),
};
export const origin = 'https://workflow.example.org';
const secret = randomUUID();
const pull = {
  number: 7, repo: change.repo, head: change.branch, base: 'develop', draft: false,
  url: 'https://github.com/example/fitness/pull/7',
};

// Keep the executor fixed. The direct candidate changes who schedules and proposes work.
const connector = new N8nConnector({
  baseUrl: origin, secret,
  types: ['github.pr.publish', 'github.pr.merge'].map(type => ({
    type, description: 'Synthetic ' + type, webhook: '/webhook/' + type,
    // The existing executor can withdraw a publication. Only the merge is irreversible.
    ...(type === 'github.pr.publish' && { undo: '/webhook/' + type }),
    target: {
      type: 'object', additionalProperties: false,
      properties: { repo: { type: 'string' }, branch: { type: 'string' }, taskId: { type: 'string' }, pr: { type: 'integer' } },
      required: type === 'github.pr.merge' ? ['repo', 'branch', 'taskId', 'pr'] : ['repo', 'branch', 'taskId'],
    },
    payload: {
      type: 'object', required: ['commit', 'title', 'draft'], additionalProperties: false,
      properties: {
        commit: { type: 'string', pattern: '^[a-f0-9]{40}$' }, title: { type: 'string' }, draft: { type: 'boolean' },
        body: { type: 'string' }, planUrl: { type: 'null' }, url: { type: 'string' }, summary: { type: 'string' },
      },
    },
  })),
});

export const policy = parsePolicy(`
id: implementation-replay
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
fallback: { tier: T3, reason: Unrecognized action. }
rules:
  - { match: worker.stop, tier: T2, reason: Check the requested stop. }
  - { match: github.pr.publish, tier: T1, reason: Open the PR for review. }
  - { match: github.pr.merge, tier: T2, reason: Review the change before merging. }
agents:
  trimtab:
    may: [worker.stop]
  implementer:
    may:
      - github.pr.publish: { repo: example/fitness, branch: "agent/*" }
      - github.pr.merge: { repo: example/fitness, branch: "agent/*" }
`);

export const options = {
  policy: fixedPolicy(policy), catalog: defaultCatalog([connector]), callbacks: connector,
  runBackgroundJobs: false,
};

/** Intercept every outbound request, including the resume notifications the caller will lose. */
export function interceptDelivery(t: TestContext) {
  const deliveries: string[] = [];
  const callbacks: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    assert.equal(url.origin, origin);
    assert.equal(typeof init.body, 'string');
    const raw = String(init.body);
    const headers = new Headers(init.headers);
    assert.equal(headers.get('x-trimtab-signature'), signN8nBody(secret, raw));
    const message = JSON.parse(raw);
    if (message.event === 'finished') {
      assert.match(url.pathname, /^\/resume\/\d+$/);
      callbacks.push(message.actionId);
      return Response.json({});
    }
    assert.equal(message.event, 'execute');
    assert.equal(url.pathname, '/webhook/' + message.type);
    assert.equal(headers.get('idempotency-key'), message.actionId);
    assert.equal(message.target.repo, pull.repo);
    assert.equal(message.target.branch, pull.head);
    assert.equal(message.payload.commit, change.commit);
    deliveries.push(message.actionId);
    if (message.type === 'github.pr.publish') {
      return Response.json({ pullRequest: pull, prNumber: pull.number, prUrl: pull.url });
    }
    assert.equal(message.type, 'github.pr.merge');
    assert.equal(message.target.pr, pull.number);
    assert.equal(message.decision.by, 'human:approver');
    return Response.json({ mergeCommit: 'c'.repeat(40), prUrl: pull.url });
  });
  return { deliveries, callbacks };
}
