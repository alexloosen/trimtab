import assert from 'node:assert/strict';
import { after, before, beforeEach } from 'node:test';
import type { Action, Actor, AuditEntry, Case, JsonObject, Role } from '@trimtab/core';
import { createPool, createUser, migrate, recordLoginSuccess, type Pool } from '@trimtab/db';
import { ageExecution, resetDatabase, simulateCompletionOutage, testDatabaseUrl } from '@trimtab/db/testing';
import type { Policy } from '@trimtab/policy';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp, type AppOptions } from '../src/app.ts';
import { loadConfig, loadPolicy } from '../src/config.ts';
import { CSRF_HEADER, SESSION_COOKIE } from '../src/routes/auth.ts';
import { hashPassword, hashToken, newToken } from '../src/services/secrets.ts';
import { createServices, type PolicySource, type Services } from '../src/services/index.ts';

// The lowest scrypt cost the server accepts; production uses the default. Read on every hash.
process.env.TRIMTAB_PASSWORD_HASH_COST = '14';

export const TEST_SETUP: Actor = { type: 'system', id: 'test-setup' };
/** The password of every user the helpers create. */
export const TEST_PASSWORD = 'correct horse battery staple';

export async function interruptCompletion(pool: Pool, services: Services, actionId: string): Promise<void> {
  await simulateCompletionOutage(pool, true);
  try {
    await assert.rejects(services.execution.runOnce(), /simulate_storage_outage/);
    assert.equal((await services.actions.get(actionId)).status, 'executing');
  } finally {
    await simulateCompletionOutage(pool, false);
  }
  await ageExecution(pool, actionId);
}

/** Target and payload that the default catalog accepts, per action type used in the tests. */
export const SAMPLES: Record<string, { target: JsonObject; payload: JsonObject }> = {
  'mail.read': { target: { mailbox: 'support', messageId: '<1@example.com>' }, payload: {} },
  'mail.send': {
    target: { to: 'customer@example.com' },
    payload: { subject: 'A question about your request', body: 'Which columns do you need?' },
  },
  'ticket.create': { target: { board: 'fitness-app' }, payload: { title: 'Export workouts as CSV' } },
  'ticket.comment': { target: { board: 'fitness-app', ticket: 'FIT-1' }, payload: { body: 'Spec attached.' } },
  'pr.merge': { target: { repo: 'fitness-app', pr: 17, base: 'main', headSha: 'a'.repeat(40) }, payload: { method: 'squash' } },
  'payment.card.charge': { target: { provider: 'stripe' }, payload: { amountEur: 49 } },
  'crm.contact.update': { target: { contact: 'customer@example.com' }, payload: { plan: 'premium' } },
};

/**
 * A policy that never changes, for tests that rate actions under a policy of their own. The policy
 * stored in the database (StoredPolicy, ADR 0018) has tests of its own in policy-versions.test.ts.
 */
export function fixedPolicy(policy: Policy): PolicySource {
  return { current: async () => policy, forDecision: async () => policy };
}

/** One logged-in user per role, created before every test. Their ids equal their roles. */
export type Who = Role | 'anonymous';

export interface TestContext {
  pool: Pool;
  /**
   * The shipped default policy without its agents section, so any test agent may propose any type.
   * Tests of capabilities use `defaultPolicy`.
   */
  policy: Policy;
  /** The shipped default policy as it is, capabilities included. */
  defaultPolicy: Policy;
  services: Services;
  app: FastifyInstance;
  /** Session cookies of the per-role users, refreshed before every test. */
  sessions: Record<Role, string>;
}

/**
 * Registers the hooks for an API test file: one app per file, and before every test a freshly
 * migrated database with an admin, an approver and an auditor who are logged in. `options` go to buildApp.
 * Needs Postgres (`npm run services:up`).
 */
export function useTestApp(options: Partial<AppOptions> = {}): TestContext {
  const context = { sessions: {} } as TestContext;
  let passwordHash: string;

  before(async () => {
    context.pool = createPool(testDatabaseUrl());
    context.defaultPolicy = await loadPolicy(loadConfig({}).policyFile);
    // Breakers would trip on tests that propose the same action again; breakers.test.ts covers them.
    context.policy = { ...context.defaultPolicy, agents: null, breakers: [] };
    context.services = createServices(context.pool, fixedPolicy(context.policy));
    // No waiting for the executor in MCP calls: tests drain it explicitly.
    context.app = buildApp({ pool: context.pool, policy: fixedPolicy(context.policy), mcp: { executionWaitMs: 0 }, ...options });
    passwordHash = await hashPassword(TEST_PASSWORD);
  });

  beforeEach(async () => {
    await resetDatabase(context.pool);
    await migrate(context.pool);
    for (const role of ['admin', 'approver', 'auditor'] as const) {
      await createUser(context.pool, { id: role, displayName: `Test ${role}`, role, passwordHash, by: TEST_SETUP });
      // A session straight from the store, so tests don't pay for a password hash; auth.test.ts covers login.
      const token = newToken('tts_');
      await recordLoginSuccess(context.pool, { userId: role, sessionTokenHash: hashToken(token), expiresAt: new Date(Date.now() + 3600_000) });
      context.sessions[role] = token;
    }
  });

  after(async () => {
    await context.app.close();
    await context.pool.end();
  });

  return context;
}

export function sessionHeaders(token: string): Record<string, string> {
  return { cookie: `${SESSION_COOKIE}=${token}`, [CSRF_HEADER]: '1' };
}

/** Thin, typed wrappers around the API for the tests. */
export function apiClient(context: TestContext) {
  /** Sends the request as the given user (admin by default), with the CSRF header the console sends. */
  const inject = (options: InjectOptions, who: Who = 'admin') =>
    context.app.inject({
      ...options,
      headers: { ...(who === 'anonymous' ? {} : sessionHeaders(context.sessions[who])), ...options.headers },
    });

  return {
    inject,

    async registerAgent(id = 'clarifier'): Promise<string> {
      const { token } = await context.services.agents.register(id, `Test agent ${id}`, TEST_SETUP);
      return token;
    },

    async openCase(title = 'Customer wants a CSV export'): Promise<Case> {
      const res = await inject({ method: 'POST', url: '/api/cases', payload: { title, source: 'mail' } }, 'approver');
      assert.equal(res.statusCode, 201, res.body);
      return res.json<Case>();
    },

    /** A valid proposal; overriding `type` picks a matching sample target and payload. */
    actionBody(caseId: string, overrides: Record<string, unknown> = {}) {
      const type = typeof overrides.type === 'string' ? overrides.type : 'mail.send';
      const sample = SAMPLES[type] ?? SAMPLES['mail.send']!;
      return {
        caseId,
        type,
        ...sample,
        reason: 'The request does not say which data should be exported.',
        compensation: null,
        ...overrides,
      };
    },

    /** As an agent: only the bearer token, no session. */
    proposeRaw(token: string | null, payload: unknown) {
      return context.app.inject({
        method: 'POST',
        url: '/api/actions',
        headers: token === null ? {} : { authorization: `Bearer ${token}` },
        payload: payload as Record<string, unknown>,
      });
    },

    async propose(token: string, caseId: string, overrides: Record<string, unknown> = {}): Promise<Action> {
      const res = await this.proposeRaw(token, this.actionBody(caseId, overrides));
      assert.equal(res.statusCode, 201, res.body);
      return res.json<Action>();
    },

    async auditEntries(): Promise<AuditEntry[]> {
      const res = await inject({ method: 'GET', url: '/api/audit?limit=1000' }, 'admin');
      assert.equal(res.statusCode, 200, res.body);
      return res.json<{ entries: AuditEntry[] }>().entries;
    },

    async verify() {
      const res = await inject({ method: 'GET', url: '/api/audit/verify' }, 'admin');
      assert.equal(res.statusCode, 200, res.body);
      return res.json<{ ok: boolean; checked: number; lastSeq?: number; lastHash?: string; seq?: number; reason?: string }>();
    },
  };
}
