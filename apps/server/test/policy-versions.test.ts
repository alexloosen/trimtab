import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { ConflictError, SERVER, ValidationError, type Action, type PolicyVersion, type PolicyVersionWithSource } from '@trimtab/core';
import { activePolicyForDecision, withTransaction } from '@trimtab/db';
import { parsePolicy, type Policy } from '@trimtab/policy';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { createServices, StoredPolicy, type Services } from '../src/services/index.ts';
import { apiClient, sessionHeaders, TEST_SETUP, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const admin = { type: 'human' as const, id: 'admin' };

/** A small policy: customer mail is T2, and T2 waits for a person unless `t2` says otherwise. */
function policySource(t2: 'queue' | 'allow' = 'queue'): string {
  return `id: test
tiers:
  T0: allow
  T1: allow
  T2: ${t2}
  T3: queue
fallback:
  tier: T3
  reason: Not covered.
rules:
  - match: mail.send
    tier: T2
    reason: Reaches the customer.
`;
}

const versionOf = (source: string) => parsePolicy(source).version;

// Services and an app that read the policy from the database, as in production.
let services: Services;
let app: FastifyInstance;
before(() => {
  services = createServices(context.pool, new StoredPolicy(context.pool));
  app = buildApp({ pool: context.pool, policy: new StoredPolicy(context.pool) });
});
after(() => app.close());

let caseId: string;
beforeEach(async () => {
  await api.registerAgent('clarifier');
  caseId = (await api.openCase()).id;
});

const proposeMail = (subject: string): Promise<Action> =>
  services.actions.propose({ ...api.actionBody(caseId, { payload: { subject, body: 'Which columns?' } }), agentId: 'clarifier' } as never);

const getAs = (url: string, who: 'auditor' | 'anonymous' = 'auditor') =>
  app.inject({ method: 'GET', url, headers: who === 'anonymous' ? {} : sessionHeaders(context.sessions[who]) });

test('the policy file becomes the first version, audited; starting again keeps it', async () => {
  const first = await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', SERVER);
  assert.equal(first.kind, 'activated');
  assert.equal(first.version.version, versionOf(policySource()));
  assert.equal(first.version.reason, 'First policy, from test.yaml');

  const again = await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', SERVER);
  assert.deepEqual([again.kind, again.version.seq], ['current', first.version.seq]);

  const entry = (await api.auditEntries()).find((candidate) => candidate.eventType === 'policy.activated');
  assert.equal(entry?.actor.id, 'server');
  assert.equal(entry?.policyVersion, first.version.version);
  assert.equal(entry?.payload.replaces, null);
  assert.match(String(entry?.payload.sourceSha256), /^[0-9a-f]{64}$/);
});

test('a policy file that differs from the active policy is not applied', async () => {
  await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', SERVER);
  const status = await services.policyVersions.fromFile(policySource('allow'), 'policies/test.yaml', SERVER);
  assert.equal(status.kind, 'differs');
  assert.equal(status.kind === 'differs' && status.fileVersion, versionOf(policySource('allow')));
  assert.equal((await services.policy.current()).version, versionOf(policySource()));
  assert.equal((await services.policyVersions.history()).length, 1);
});

test('a new version decides the next proposal without a restart, and each decision names its version', async () => {
  await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', SERVER);
  const before = await proposeMail('Before');
  assert.deepEqual([before.status, before.policyVersion], ['queued', versionOf(policySource())]);

  const active = await services.policyVersions.active();
  await services.policyVersions.activate({ source: policySource('allow'), reason: 'Let customer mail through.', by: admin, replaces: active?.seq ?? null });

  const after = await proposeMail('After');
  assert.deepEqual([after.status, after.policyVersion], ['approved', versionOf(policySource('allow'))]);
  assert.equal((await getAs('/api/policy')).json<Policy>().version, versionOf(policySource('allow')));
  // The decision made before the change keeps the version it was made under.
  assert.equal((await services.actions.get(before.id)).policyVersion, versionOf(policySource()));
});

test('a change based on a version that was replaced meanwhile is refused', async () => {
  const first = await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', SERVER);
  await services.policyVersions.activate({ source: policySource('allow'), reason: 'First change.', by: admin, replaces: first.version.seq });
  await assert.rejects(
    services.policyVersions.activate({ source: policySource(), reason: 'Second change, unaware of the first.', by: admin, replaces: first.version.seq }),
    (error) => error instanceof ConflictError && /not the one this change was based on/.test(error.message),
  );
  assert.equal((await services.policyVersions.history()).length, 2);
});

test('an invalid policy or a change without a reason is refused, and nothing changes', async () => {
  const first = await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', SERVER);
  const replace = (source: string, reason: string) => services.policyVersions.activate({ source, reason, by: admin, replaces: first.version.seq });
  await assert.rejects(replace(policySource().replace('tier: T2', 'tier: T9'), 'Typo.'), (error) => error instanceof ValidationError && /invalid/.test(error.message));
  await assert.rejects(replace(policySource('allow'), '  '), (error) => error instanceof ValidationError && /why/.test(error.message));
  assert.equal((await services.policyVersions.history()).length, 1);
});

test('a proposal being rated holds back a new version until it is recorded', async () => {
  const first = await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', SERVER);
  let activated = false;
  let activation: Promise<unknown> | undefined;
  await withTransaction(context.pool, async (client) => {
    assert.equal((await activePolicyForDecision(client))?.seq, first.version.seq);
    activation = services.policyVersions
      .activate({ source: policySource('allow'), reason: 'Meanwhile.', by: admin, replaces: first.version.seq })
      .then(() => (activated = true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(activated, false, 'the new version waited for the decision in flight');
  });
  await activation;
  assert.equal((await services.policy.current()).version, versionOf(policySource('allow')));
});

test('auditors read the versions and each one with its source; others are turned away', async () => {
  const first = await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', SERVER);
  await services.policyVersions.activate({ source: policySource('allow'), reason: 'Let customer mail through.', by: admin, replaces: first.version.seq });

  const history = (await getAs('/api/policy/versions')).json<PolicyVersion[]>();
  assert.deepEqual(
    history.map((version) => [version.version, version.activatedBy.id, version.reason]),
    [
      [versionOf(policySource('allow')), 'admin', 'Let customer mail through.'],
      [versionOf(policySource()), 'server', 'First policy, from test.yaml'],
    ],
  );
  assert.equal('source' in (history[0] ?? {}), false);

  const one = (await getAs(`/api/policy/versions/${first.version.seq}`)).json<PolicyVersionWithSource>();
  assert.equal(one.source, policySource());
  assert.equal((await getAs('/api/policy/versions/999')).statusCode, 404);
  assert.equal((await getAs('/api/policy/versions')).statusCode, 200);
  assert.equal((await getAs('/api/policy/versions', 'anonymous')).statusCode, 401);
});

test('policy versions cannot be changed or deleted', async () => {
  await services.policyVersions.fromFile(policySource(), 'policies/test.yaml', TEST_SETUP);
  await assert.rejects(context.pool.query("UPDATE policy_versions SET reason = 'rewritten'"), /append-only/);
  await assert.rejects(context.pool.query('DELETE FROM policy_versions'), /append-only/);
});
