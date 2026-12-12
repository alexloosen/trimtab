import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, beforeEach, test } from 'node:test';
import { SERVER, type Action, type IncidentDetail, type PolicyVersion, type PostmortemText } from '@trimtab/core';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.ts';
import { loadConfig } from '../src/config.ts';
import { createServices, StoredPolicy, type Services } from '../src/services/index.ts';
import { apiClient, sessionHeaders, useTestApp, type Who } from './helpers.ts';

const context = useTestApp();
const api = apiClient(context);

let shipped: string;
let services: Services;
let app: FastifyInstance;
before(async () => {
  shipped = await readFile(loadConfig({}).policyFile, 'utf8');
  services = createServices(context.pool, new StoredPolicy(context.pool));
  app = buildApp({ pool: context.pool, policy: new StoredPolicy(context.pool) });
});
after(() => app.close());

const inject = (method: 'GET' | 'POST', url: string, who: Who, payload?: Record<string, unknown>) =>
  app.inject({ method, url, payload, headers: who === 'anonymous' ? {} : sessionHeaders(context.sessions[who as 'admin']) });

let incident: IncidentDetail;
let draft: Action;
beforeEach(async () => {
  await services.policyVersions.fromFile(shipped, 'default.yaml', SERVER);
  const token = await api.registerAgent('clarifier');
  const caseId = (await api.openCase()).id;
  draft = await api.propose(token, caseId, { type: 'mail.send' });
  const opened = await inject('POST', '/api/incidents', 'approver', {
    title: 'Clarifier drafts the same mail again and again',
    summary: 'Three identical drafts in TT-1.',
    agentId: 'clarifier',
    caseIds: [caseId],
    actionIds: [draft.id],
    pauseAgent: true,
  });
  assert.equal(opened.statusCode, 201, opened.body);
  incident = opened.json<IncidentDetail>();
});

const resolve = async () => {
  await inject('POST', `/api/incidents/${incident.id}/notes`, 'approver', { text: 'Its role waits for a word Trimtab never sends.' });
  const res = await inject('POST', `/api/incidents/${incident.id}/resolve`, 'approver', { resolution: 'Fixed the role; the agent stays paused until reviewed.' });
  assert.equal(res.statusCode, 200, res.body);
};

const postmortem = (overrides: Partial<PostmortemText> = {}): PostmortemText => ({
  summary: 'The clarifier saved one draft three times.',
  impact: 'Three drafts in the customer folder; nothing was sent.',
  timeline: 'Breaker tripped on the third draft.',
  cause: 'The role told it to repeat until confirmed.',
  helped: 'The repeat breaker.',
  hurt: 'Nobody reviewed the role before it ran.',
  followUps: 'Hold drafts after two repeats.',
  ...overrides,
});

test('the draft starts from the incident: summary, notes as cause, resolution as follow-up, and a timeline from the audit log', async () => {
  await resolve();
  const res = await inject('GET', `/api/incidents/${incident.id}/postmortem/draft`, 'approver');
  assert.equal(res.statusCode, 200, res.body);
  const text = res.json<PostmortemText>();
  assert.equal(text.summary, 'Three identical drafts in TT-1.');
  assert.equal(text.cause, 'Its role waits for a word Trimtab never sends.');
  assert.equal(text.followUps, 'Fixed the role; the agent stays paused until reviewed.');
  const lines = text.timeline.split('\n');
  assert.ok(lines.some((line) => /clarifier: action\.proposed mail\.send$/.test(line)), text.timeline);
  assert.ok(lines.some((line) => /approver: incident\.resolved$/.test(line)), text.timeline);
  assert.match(lines[0] ?? '', /^\d{4}-\d\d-\d\d \d\d:\d\d {2}/);
});

test('a postmortem is written once the incident is resolved, makes it reviewed, and is audited by hash', async () => {
  const early = await inject('POST', `/api/incidents/${incident.id}/postmortem`, 'approver', { ...postmortem() });
  assert.equal(early.statusCode, 409);
  assert.match(early.json<{ error: string }>().error, /resolve it before writing its postmortem/);

  await resolve();
  const res = await inject('POST', `/api/incidents/${incident.id}/postmortem`, 'approver', { ...postmortem() });
  assert.equal(res.statusCode, 200, res.body);
  const reviewed = res.json<IncidentDetail>();
  assert.equal(reviewed.status, 'reviewed');
  assert.equal(reviewed.postmortem?.cause, 'The role told it to repeat until confirmed.');
  assert.equal(reviewed.postmortem?.writtenBy.id, 'approver');

  const entry = (await api.auditEntries()).find((candidate) => candidate.eventType === 'incident.reviewed');
  assert.match(String(entry?.payload.postmortemSha256), /^[0-9a-f]{64}$/);
  assert.equal(JSON.stringify(entry?.payload).includes('repeat until confirmed'), false, 'the text stays out of the audit log');

  assert.equal((await inject('POST', `/api/incidents/${incident.id}/postmortem`, 'approver', { ...postmortem() })).statusCode, 409);
  // A reviewed incident is no longer counted as unresolved.
  assert.equal((await inject('GET', '/api/incidents?unresolved=true', 'auditor')).json<unknown[]>().length, 0);
});

test('a postmortem needs a summary and a cause; auditors may not write one', async () => {
  await resolve();
  assert.equal((await inject('POST', `/api/incidents/${incident.id}/postmortem`, 'approver', { ...postmortem({ cause: '  ' }) })).statusCode, 400);
  assert.equal((await inject('POST', `/api/incidents/${incident.id}/postmortem`, 'auditor', { ...postmortem() })).statusCode, 403);
});

test('the postmortem downloads as Markdown', async () => {
  await resolve();
  assert.equal((await inject('GET', `/api/incidents/${incident.id}/postmortem.md`, 'auditor')).statusCode, 400);
  await inject('POST', `/api/incidents/${incident.id}/postmortem`, 'approver', { ...postmortem({ impact: '' }) });
  const res = await inject('GET', `/api/incidents/${incident.id}/postmortem.md`, 'auditor');
  assert.equal(res.statusCode, 200);
  assert.match(String(res.headers['content-type']), /^text\/markdown/);
  assert.match(String(res.headers['content-disposition']), /filename="postmortem-INC-1\.md"/);
  assert.match(res.body, /^# Postmortem INC-1: Clarifier drafts the same mail again and again\n/);
  assert.match(res.body, /## Cause\n\nThe role told it to repeat until confirmed\.\n/);
  assert.match(res.body, /## Impact\n\n—\n/);
});

test('a policy change proposed from the incident is linked to it; another person approves it', async () => {
  await resolve();
  const stricter = shipped.replace(/(- name: same-action-again\n {4}when: repeat\n {4}count: )3/, '$12');
  assert.notEqual(stricter, shipped);
  const res = await inject('POST', `/api/incidents/${incident.id}/policy-changes`, 'admin', { source: stricter, summary: 'Hold a repeated action at the second time.' });
  assert.equal(res.statusCode, 201, res.body);
  const change = res.json<Action>();
  assert.equal(change.reason, 'Hold a repeated action at the second time. (follow-up of INC-1)');
  assert.equal(change.riskTier, 'T3');

  const linked = (await inject('GET', `/api/incidents/${incident.id}`, 'auditor')).json<IncidentDetail>();
  assert.ok(linked.links.some((link) => link.type === 'action' && link.id === change.id && /policy\.change by trimtab \(queued\)/.test(link.label)));
  assert.ok((await api.auditEntries()).some((entry) => entry.eventType === 'incident.linked' && entry.payload.id === change.id));

  assert.equal((await inject('POST', `/api/actions/${change.id}/approve`, 'admin', { revision: change.revision })).statusCode, 403);
  assert.equal((await inject('POST', `/api/actions/${change.id}/approve`, 'approver', { revision: change.revision })).statusCode, 200);
  await services.execution.drain();
  const [active] = (await inject('GET', '/api/policy/versions', 'auditor')).json<PolicyVersion[]>();
  assert.equal(active?.change?.actionId, change.id);
  assert.equal((await services.policy.current()).breakers.find((breaker) => breaker.name === 'same-action-again')?.when, 'repeat');
  assert.deepEqual(
    (await services.policy.current()).breakers.filter((breaker) => breaker.name === 'same-action-again').map((breaker) => (breaker.when === 'repeat' ? breaker.count : 0)),
    [2],
  );
  // Only admins propose policy changes.
  assert.equal((await inject('POST', `/api/incidents/${incident.id}/policy-changes`, 'approver', { source: stricter, summary: 'Mine.' })).statusCode, 403);
});
