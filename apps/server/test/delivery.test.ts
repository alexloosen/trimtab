import assert from 'node:assert/strict';
import { test } from 'node:test';
import { SERVER, type DeliveryStage } from '@trimtab/core';
import { findPullRequestByNumber, recordPullRequestEvents, trackPullRequest } from '@trimtab/db';
import Fastify from 'fastify';
import { defaultCatalog, N8nConnector, signN8nBody } from '@trimtab/connectors';
import { createServices } from '../src/services/index.ts';
import { buildApp } from '../src/app.ts';
import { hashToken } from '../src/services/secrets.ts';
import { releaseFeeds } from '../src/services/delivery-service.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);
const repo = 'example/app';
const commit = 'a'.repeat(40);
const artifact = 'sha256:' + 'b'.repeat(64);

test('Docker staging requires separate full container IDs per tenant and refuses production', () => {
  const baseline = 'a'.repeat(64);
  const candidate = 'b'.repeat(64);
  const feed = { repo, environment: 'staging', tokenHash: hashToken('ci'), docker: { baseline, candidate } };
  const parse = (overrides = {}) => releaseFeeds(JSON.stringify({ default: { ...feed, ...overrides } }));
  assert.throws(() => parse({ environment: 'production' }), /staging/);
  assert.throws(() => parse({ docker: { baseline, candidate: baseline } }), /staging/);
  assert.throws(() => parse({ docker: { baseline, candidate: '--help' } }), /staging/);
  assert.throws(() => releaseFeeds(JSON.stringify({ default: feed, second: feed })), /staging/);
  assert.deepEqual(parse().get('default'), feed);
});

for (const failed of [false, true]) {
  test(failed ? 'failed health blocks delivery and recovery records the restored artifact' :
    'only pinned CI can advance a merged case once through deployment, verification and delivery', async t => {
    const ci = await api.registerAgent('ci');
    const intake = await api.registerAgent('intake');
    const feed = { repo, environment: 'staging', tokenHash: hashToken(ci) };
    const app = buildApp({ pool: context.pool, policy: fixedPolicy(context.policy), releaseFeeds: new Map([['default', feed]]) });
    t.after(() => app.close());
    const { id } = await api.openCase();
    const workflow = Fastify();
    const calls: string[] = [];
    const secret = 'synthetic';
    workflow.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, body, done) => done(null, body));
    workflow.post('/*', async request => {
      const raw = String(request.body);
      assert.equal(request.headers['x-trimtab-signature'], signN8nBody(secret, raw));
      assert.equal(JSON.parse(raw).target.artifact, artifact);
      calls.push(request.url);
      return { summary: 'Staging request accepted' };
    });
    const baseUrl = await workflow.listen({ host: '127.0.0.1', port: 0 });
    t.after(() => workflow.close());
    const connector = new N8nConnector({
      baseUrl, secret, types: ['promote', 'rollback'].map(verb => ({
        type: 'deployment.' + verb, description: 'Staging ' + verb, webhook: '/webhook/staging-' + verb,
        target: { type: 'object' }, payload: { type: 'object' },
      })),
    });
    const services = createServices(context.pool, fixedPolicy(context.policy), { catalog: defaultCatalog([connector]), releaseFeed: feed });
    const propose = (verb: string, override = {}) => services.actions.propose({
      caseId: id, type: 'deployment.' + verb, agentId: 'intake', target: { environment: 'staging', artifact, commit, repo, ...override },
      payload: {}, reason: 'Staging rehearsal',
    });
    async function authorize(verb: string) {
      const action = await propose(verb);
      assert.equal(action.status, 'queued');
      await assert.rejects(services.actions.amend(action.id, {
        target: { ...action.target, environment: 'production' }, by: { type: 'human', id: 'approver' },
      }), /new proposal/);
      await services.actions.decide(action.id, { revision: action.revision, approve: true, by: { type: 'human', id: 'approver' } });
      await services.execution.drain();
      assert.equal(calls.at(-1), '/webhook/staging-' + verb);
    }
    const action = await api.propose(intake, id, { type: 'pr.open', target: { repo, head: 'agent/release', base: 'main' },
      payload: { title: 'Release', body: 'Synthetic release', draft: true } });
    await trackPullRequest(context.pool, id, action.id, { repo, number: 7, headSha: commit, head: 'agent/release', base: 'main', url: 'https://example.test/7' }, SERVER);
    const pull = await findPullRequestByNumber(context.pool, repo, 7);
    assert.ok(pull);
    const record = (stage: DeliveryStage, extra = {}, token = ci) => app.inject({
      method: 'POST', url: '/api/cases/' + id + '/delivery', headers: { authorization: 'Bearer ' + token },
      payload: { stage, repo, pr: 7, commit, artifact, environment: 'staging', ...extra },
    });
    const report = () => app.inject({ method: 'POST', url: '/api/actions', headers: { authorization: 'Bearer ' + intake },
      payload: api.actionBody(id) });
    assert.equal((await record('deployed')).statusCode, 409);
    await recordPullRequestEvents(context.pool, pull, [{ externalId: 'merged', kind: 'merged', author: 'human', body: '', url: null, occurredAt: new Date() }], SERVER);
    assert.deepEqual((await services.cases.list())[0]?.delivery, { separate: true, merged: { repo, number: 7 }, events: [] });
    assert.equal((await report()).statusCode, 409);
    assert.equal((await record('deployed', {}, intake)).statusCode, 403);
    assert.equal((await record('tested', { commit: 'f'.repeat(40) })).statusCode, 409);
    assert.equal((await record('delivered')).statusCode, 409);
    await assert.rejects(propose('promote'), /exact staging/);
    assert.equal((await record('tested')).statusCode, 200);
    await assert.rejects(propose('promote', { environment: 'production' }), /exact staging/);
    await assert.rejects(propose('promote', { artifact: 'sha256:' + 'f'.repeat(64) }), /exact staging/);
    await authorize('promote');
    assert.equal((await record('deployed')).statusCode, 200);
    assert.equal((await record('verified', { artifact: 'sha256:' + 'c'.repeat(64) })).statusCode, 409);
    if (failed) {
      assert.equal((await record('failed')).statusCode, 200);
      assert.deepEqual((await services.cases.list())[0]?.delivery, await services.delivery.history(id));
      assert.equal((await record('verified')).statusCode, 409);
      const incident = await api.inject({ method: 'POST', url: '/api/incidents', payload: { title: 'Health failed', caseIds: [id] } });
      await authorize('rollback');
      assert.equal(calls.length, 2);
      const restoredArtifact = 'sha256:' + 'd'.repeat(64);
      assert.equal((await record('rolled_back', { incidentId: incident.json().id, restoredArtifact })).statusCode, 200);
      assert.equal((await report()).statusCode, 409);
      assert.equal((await api.auditEntries()).at(-1)?.payload.restoredArtifact, restoredArtifact);
    } else {
      assert.equal((await record('verified')).statusCode, 200);
      const responses = await Promise.all([record('delivered'), record('delivered')]);
      assert.deepEqual(responses.map(response => response.json().recorded).sort(), [false, true]);
      assert.equal((await api.auditEntries()).filter(entry => entry.eventType === 'delivery.delivered').length, 1);
      assert.equal((await report()).statusCode, 201);
    }
  });
}
