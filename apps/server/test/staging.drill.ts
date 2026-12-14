import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { DockerStagingConnector } from '@trimtab/connectors';
import { SERVER, type DeliveryStage } from '@trimtab/core';
import { findPullRequestByNumber, recordPullRequestEvents, trackPullRequest } from '@trimtab/db';
import { buildApp } from '../src/app.ts';
import { releaseFeeds } from '../src/services/delivery-service.ts';
import { createServices, type Services } from '../src/services/index.ts';
import { hashToken } from '../src/services/secrets.ts';
import { apiClient, fixedPolicy, useTestApp } from './helpers.ts';

const context = useTestApp();
const repo = 'example/app';
const commit = 'a'.repeat(40);

function docker(...args: string[]) {
  return execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 30_000 }).trim();
}

/** Build two distinct throwaway versions offline. Neither the app nor the probe needs host networking. */
function slots(t: TestContext) {
  const base = process.env.TRIMTAB_DRILL_IMAGE;
  if (!base || !/^[a-z0-9][a-z0-9./:_-]*@sha256:[a-f0-9]{64}$/.test(base)) throw new Error('Set TRIMTAB_DRILL_IMAGE to a local Node image by digest');
  const containers: string[] = [];
  const images: string[] = [];
  t.after(() => {
    if (containers.length) docker('rm', '-f', '-v', ...containers);
    if (images.length) docker('image', 'rm', '--no-prune', ...images);
  });
  const create = (...args: string[]) => {
    const id = docker('create', '--pull=never', '--network=none', ...args);
    assert.match(id, /^[a-f0-9]{64}$/);
    containers.push(id);
    return id;
  };
  return (status: 200 | 503) => {
    const script = `require('node:http').createServer((req,res)=>{res.writeHead(${status});res.end('${randomUUID()}')}).listen(8080,'127.0.0.1')`;
    const seed = create('--entrypoint', 'node', base, '-e', script);
    const artifact = docker('commit', seed);
    assert.match(artifact, /^sha256:[a-f0-9]{64}$/);
    images.push(artifact);
    const probe = `node -e "fetch('http://127.0.0.1:8080').then(r=>process.exit(r.ok?0:1))"`;
    const id = create('--user=1000:1000', '--init', '--read-only', '--cap-drop=ALL', '--security-opt=no-new-privileges:true',
      '--label=io.trimtab.environment=staging', '--label=io.trimtab.repository=' + repo, '--label=io.trimtab.tenant=default',
      '--health-cmd', probe, '--health-interval=1s', '--health-timeout=3s', '--health-retries=1', '--health-start-period=2s', artifact);
    return { id, artifact };
  };
}

function status(id: string) {
  return docker('inspect', '--format', '{{.State.Status}} {{with index .State "Health"}}{{.Status}}{{end}}', id);
}

for (const fails of [true, false]) {
  test(fails ? 'a real HTTP 503 blocks delivery and an approved incident rollback restores the original healthy image'
    : 'only a healthy approved Docker promotion allows the CI delivery receipt', async t => {
    const create = slots(t);
    const baseline = create(200);
    const candidate = create(fails ? 503 : 200);
    docker('start', baseline.id);
    for (let i = 0; i < 30 && status(baseline.id) !== 'running healthy'; i++) await wait(300);
    assert.equal(status(baseline.id), 'running healthy');
    const api = apiClient(context);
    const ci = await api.registerAgent('ci');
    const intake = await api.registerAgent('intake');
    const feed = { repo, environment: 'staging', tokenHash: hashToken(ci), docker: { baseline: baseline.id, candidate: candidate.id } };
    await assert.rejects(new DockerStagingConnector('second', repo, feed.docker).check(), /enrolled tenant/);
    await assert.rejects(new DockerStagingConnector('default', 'another/project', feed.docker).check(), /enrolled tenant/);
    let worker: Services | undefined;
    const app = buildApp({
      pool: context.pool, policy: fixedPolicy(context.policy), releaseFeeds: releaseFeeds(JSON.stringify({ default: feed })),
      onReady: async services => { worker = services; },
    });
    t.after(() => app.close());
    await app.ready();
    assert.ok(worker);
    const services = worker;
    const client = apiClient({ ...context, app, services });
    const { id } = await client.openCase();
    const action = await client.propose(intake, id, { type: 'pr.open', target: { repo, head: 'agent/release', base: 'main' },
      payload: { title: 'Release', body: 'Synthetic release', draft: true } });
    await trackPullRequest(context.pool, id, action.id, { repo, number: 7, headSha: commit, head: 'agent/release', base: 'main', url: 'https://example.test/7' }, SERVER);
    const pull = await findPullRequestByNumber(context.pool, repo, 7);
    assert.ok(pull);
    await recordPullRequestEvents(context.pool, pull, [{ externalId: 'merged', kind: 'merged', author: 'human', body: '', url: null, occurredAt: new Date() }], SERVER);
    const release = { repo, commit, artifact: candidate.artifact, environment: 'staging' };
    const report = (stage: DeliveryStage, extra = {}) => app.inject({
      method: 'POST', url: '/api/cases/' + id + '/delivery', headers: { authorization: 'Bearer ' + ci },
      payload: { ...release, pr: 7, stage, ...extra },
    });
    const change = (type: string, extra: Record<string, string>) => client.actionBody(id, {
      type: 'deployment.' + type, target: { ...release, ...extra }, payload: {}, reason: 'Staging drill',
    });
    async function approve(verb: string, extra: Record<string, string>) {
      const proposed = await client.propose(intake, id, change(verb, extra));
      assert.equal(proposed.status, 'queued');
      const decision = { method: 'POST' as const, url: '/api/actions/' + proposed.id + '/approve', payload: { revision: proposed.revision } };
      assert.equal((await client.inject(decision, 'auditor')).statusCode, 403);
      const approved = await client.inject(decision, 'approver');
      assert.equal(approved.statusCode, 200, approved.body);
      await services.execution.drain();
      const completed = await services.actions.get(proposed.id);
      assert.equal(completed.status, 'executed', completed.execution?.error ?? undefined);
      assert.equal(completed.execution?.connectorId, 'docker-staging');
      return proposed.id;
    }
    assert.equal((await report('tested', { artifact: baseline.artifact })).statusCode, 409);
    const tested = await report('tested');
    assert.equal(tested.statusCode, 200, tested.body);
    for (const stage of ['deployed', 'verified', 'rolled_back', 'delivered'] as const) assert.equal((await report(stage)).statusCode, 409);
    const previousArtifact = baseline.artifact;
    const switched = createServices(context.pool, fixedPolicy(context.policy), {
      releaseFeed: { ...feed, docker: { baseline: candidate.id, candidate: baseline.id } },
    });
    await assert.rejects(switched.actions.propose({
      caseId: id, agentId: 'intake', type: 'deployment.promote', target: { ...release, previousArtifact }, payload: {}, reason: 'Swapped slots',
    }), /exact staging/);
    await assert.rejects(switched.delivery.record(id, { ...release, stage: 'tested', pr: 7 }, 'ci', ci), /slots changed/);
    assert.equal((await client.proposeRaw(intake, change('promote', { previousArtifact: candidate.artifact }))).statusCode, 409);
    assert.equal(status(candidate.id), 'created');
    const promotion = await approve('promote', { previousArtifact });
    assert.match(status(baseline.id), /^exited/);
    assert.equal(status(candidate.id), fails ? 'running unhealthy' : 'running healthy');
    assert.equal((await report('tested')).json().recorded, false);
    assert.equal((await client.proposeRaw(intake, change('promote', { previousArtifact }))).statusCode, 409);
    const outcome = (await services.delivery.history(id)).events.at(-1);
    assert.equal(outcome?.actionId, promotion);
    assert.equal(outcome?.approvedBy, 'approver');
    assert.equal(outcome?.health, fails ? 'unhealthy' : 'healthy');
    if (fails) {
      assert.equal((await report('delivered')).statusCode, 409);
      const restoredArtifact = baseline.artifact;
      assert.equal((await client.proposeRaw(intake, change('rollback', { restoredArtifact, incidentId: randomUUID() }))).statusCode, 409);
      const incident = await client.inject({ method: 'POST', url: '/api/incidents', payload: { title: 'Staging returned 503', caseIds: [id] } });
      const incidentId = incident.json<{ id: string }>().id;
      assert.equal((await client.proposeRaw(intake, change('rollback', { restoredArtifact: candidate.artifact, incidentId }))).statusCode, 409);
      const recovery = await approve('rollback', { restoredArtifact, incidentId });
      assert.equal(status(baseline.id), 'running healthy');
      assert.match(status(candidate.id), /^exited/);
      const { events, merged } = await services.delivery.history(id);
      assert.deepEqual(merged, { repo, number: 7 });
      assert.deepEqual(events.map(event => event.stage), ['tested', 'deployed', 'failed', 'rolled_back']);
      assert.equal(events.at(-1)?.actionId, recovery);
      assert.equal(events.at(-1)?.health, 'healthy');
      assert.equal(events.at(-1)?.restoredArtifact, baseline.artifact);
      assert.equal(events.at(-1)?.incidentId, incidentId);
      assert.equal((await report('delivered')).statusCode, 409);
    } else {
      assert.equal((await report('delivered')).statusCode, 200);
      assert.deepEqual((await services.delivery.history(id)).events.map(event => event.stage), ['tested', 'deployed', 'verified', 'delivered']);
    }
    assert.equal((await client.verify()).ok, true);
  });
}
