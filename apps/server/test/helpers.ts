import assert from 'node:assert/strict';
import { after, before, beforeEach } from 'node:test';
import type { Action, Actor, AuditEntry, Case } from '@trimtab/core';
import { createPool, migrate, type Pool } from '@trimtab/db';
import { resetDatabase, testDatabaseUrl } from '@trimtab/db/testing';
import type { Policy } from '@trimtab/policy';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig, loadPolicy } from '../src/config.ts';
import { createServices, type Services } from '../src/services/index.ts';

export const OPERATOR: Actor = { type: 'human', id: 'test-operator' };
export const TEST_ADMIN: Actor = { type: 'system', id: 'test-setup' };

export interface TestContext {
  pool: Pool;
  policy: Policy;
  services: Services;
  /** The API with OPERATOR configured. */
  app: FastifyInstance;
  /** The API without an operator, which refuses decisions. */
  appWithoutOperator: FastifyInstance;
}

/**
 * Registers the hooks for an API test file: one app per file, and a freshly migrated, empty
 * trimtab_test database before every test. Needs Postgres (`npm run db:up`).
 */
export function useTestApp(): TestContext {
  const context = {} as TestContext;

  before(async () => {
    context.pool = createPool(testDatabaseUrl());
    context.policy = await loadPolicy(loadConfig({}).policyFile);
    context.services = createServices(context.pool, context.policy);
    context.app = buildApp({ pool: context.pool, policy: context.policy, operator: OPERATOR });
    context.appWithoutOperator = buildApp({ pool: context.pool, policy: context.policy, operator: null });
  });

  beforeEach(async () => {
    await resetDatabase(context.pool);
    await migrate(context.pool);
  });

  after(async () => {
    await context.app.close();
    await context.appWithoutOperator.close();
    await context.pool.end();
  });

  return context;
}

/** Thin, typed wrappers around the API for the tests. */
export function apiClient(context: TestContext) {
  const inject = (options: InjectOptions) => context.app.inject(options);

  return {
    inject,

    async registerAgent(id = 'clarifier'): Promise<string> {
      const { token } = await context.services.agents.register(id, `Test agent ${id}`, TEST_ADMIN);
      return token;
    },

    async openCase(title = 'Customer wants a CSV export'): Promise<Case> {
      const res = await inject({ method: 'POST', url: '/api/cases', payload: { title, source: 'mail' } });
      assert.equal(res.statusCode, 201, res.body);
      return res.json<Case>();
    },

    actionBody(caseId: string, overrides: Record<string, unknown> = {}) {
      return {
        caseId,
        type: 'mail.send',
        target: { to: 'customer@example.com' },
        payload: { subject: 'A question about your request', body: 'Which columns do you need?' },
        reason: 'The request does not say which data should be exported.',
        compensation: null,
        ...overrides,
      };
    },

    proposeRaw(token: string | null, payload: unknown) {
      return inject({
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
      const res = await inject({ method: 'GET', url: '/api/audit?limit=1000' });
      assert.equal(res.statusCode, 200);
      return res.json<{ entries: AuditEntry[] }>().entries;
    },

    async verify() {
      const res = await inject({ method: 'GET', url: '/api/audit/verify' });
      assert.equal(res.statusCode, 200);
      return res.json<{ ok: boolean; checked: number; lastSeq?: number; lastHash?: string; seq?: number; reason?: string }>();
    },
  };
}
