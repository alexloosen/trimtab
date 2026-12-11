import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { parsePipeline, rulesFor, unknownRoles, type PipelineEvent } from '../src/index.ts';

const SHIPPED = readFileSync(new URL('../../../pipelines/customer-request.yaml', import.meta.url), 'utf8');

const PIPELINE = `
id: test
rules:
  - name: intake
    stage: Intake
    on: message.received
    when: { first: true }
    run: intake
    task: Read the mail.
  - name: follow-up
    stage: Clarifying
    on: action.executed
    when: { type: [ticket.create, ticket.comment], agent: intake }
    run: clarifier
    task: Ask.
  - name: any-merge
    stage: Done
    on: pr.merged
    run: intake
    task: Report back.
`;

const event = (name: PipelineEvent['name'], attributes: PipelineEvent['attributes']): PipelineEvent => ({ name, caseId: 'c', seq: 1, attributes });

test('the shipped pipeline is valid', () => {
  const pipeline = parsePipeline(SHIPPED);
  assert.equal(pipeline.id, 'customer-request');
  assert.match(pipeline.version, /^customer-request@[0-9a-f]{12}$/);
  assert.equal(pipeline.maxRunsPerCase, 12);
  assert.ok(pipeline.rules.length >= 8);
});

test('rules fire for their event when every condition holds; a list accepts any of its values', () => {
  const pipeline = parsePipeline(PIPELINE);
  const names = (e: PipelineEvent) => rulesFor(pipeline, e).map((rule) => rule.name);
  assert.deepEqual(names(event('message.received', { first: true })), ['intake']);
  assert.deepEqual(names(event('message.received', { first: false })), []);
  assert.deepEqual(names(event('action.executed', { type: 'ticket.comment', agent: 'intake' })), ['follow-up']);
  assert.deepEqual(names(event('action.executed', { type: 'ticket.comment', agent: 'planner' })), []);
  assert.deepEqual(names(event('pr.merged', { repo: 'acme/app' })), ['any-merge'], 'no conditions: every event of that name');
});

test('the version follows the content, not the line endings', () => {
  assert.equal(parsePipeline(PIPELINE).version, parsePipeline(PIPELINE.replace(/\n/g, '\r\n')).version);
  assert.notEqual(parsePipeline(PIPELINE).version, parsePipeline(PIPELINE.replace('Ask.', 'Ask nicely.')).version);
});

test('mistakes are refused with the place they are in', () => {
  const broken = (from: string, to: string) => () => parsePipeline(PIPELINE.replace(from, to));
  assert.throws(broken('on: pr.merged', 'on: pr.exploded'), /pipeline\.rules\[2\]\.on "pr\.exploded" is not an event/);
  assert.throws(
    broken('when: { first: true }', 'when: { sender: x }'),
    /rules\[0\]\.when\.sender: message\.received has no attribute sender; it has first/,
  );
  assert.throws(broken('when: { first: true }', 'when: { first: "yes" }'), /rules\[0\]\.when\.first must be a boolean/);
  assert.throws(broken('name: any-merge', 'name: intake'), /the name intake is used twice/);
  assert.throws(broken('    task: Ask.', '    task: Ask.\n    priority: high'), /rules\[1\]\.priority is not a known field/);
  assert.throws(() => parsePipeline('id: x\nrules: []'), /rules must be a non-empty list/);
  assert.throws(() => parsePipeline('id: x\nmaxRunsPerCase: 0\nrules: [{}]'), /maxRunsPerCase must be a positive whole number/);
});

test('agents without a role definition are reported', () => {
  assert.deepEqual(unknownRoles(parsePipeline(PIPELINE), ['intake']), ['clarifier']);
  assert.deepEqual(unknownRoles(parsePipeline(PIPELINE), ['intake', 'clarifier']), []);
});

test('deterministic propose rules parse, reject run+propose collisions, and do not require an LLM role', () => {
  const pipeline = parsePipeline(`
id: review-flow
rules:
  - name: review-pr
    stage: Review
    on: pr.updated
    run: reviewer
    task: Re-review the PR.
  - name: queue-merge
    stage: Release
    on: pr.reviewed
    when: { verdict: approved }
    propose:
      type: pr.merge
      agent: release
      method: squash
      reason: Automated review approved the PR.
`);
  assert.equal(pipeline.rules[1]?.propose?.type, 'pr.merge');
  assert.equal(pipeline.rules[1]?.propose?.method, 'squash');
  assert.deepEqual(unknownRoles(pipeline, ['reviewer']), []);
  assert.deepEqual(
    rulesFor(pipeline, event('pr.updated', { repo: 'acme/app' })).map((r) => r.name),
    ['review-pr'],
  );
  assert.throws(
    () =>
      parsePipeline(`
id: bad
rules:
  - name: both
    stage: Release
    on: pr.reviewed
    run: release
    task: Merge.
    propose: { type: pr.merge, agent: release, reason: Nope. }
`),
    /may set either run\/task or propose, not both/,
  );
});

test('action.queued and plan.reviewed events match structured plan review rules', () => {
  const shipped = parsePipeline(SHIPPED);
  assert.deepEqual(
    rulesFor(shipped, event('action.queued', { type: 'plan.propose', agent: 'planner', tier: 'T2' })).map((r) => r.name),
    ['review-proposed-plan'],
  );
  assert.deepEqual(
    rulesFor(shipped, event('action.queued', { type: 'mail.send', agent: 'clarifier', tier: 'T2' })).map((r) => r.name),
    [],
  );

  const custom = parsePipeline(`
id: plan-flow
rules:
  - name: review-t3-plan
    stage: Plan review
    on: action.queued
    when: { type: plan.propose, tier: T3 }
    run: reviewer
    task: Review critical plan.
  - name: revise-plan
    stage: Specifying
    on: plan.reviewed
    when: { verdict: changes_requested }
    run: planner
    task: Address plan review findings.
`);
  assert.deepEqual(
    rulesFor(custom, event('action.queued', { type: 'plan.propose', agent: 'planner', tier: 'T2' })).map((r) => r.name),
    [],
  );
  assert.deepEqual(
    rulesFor(custom, event('action.queued', { type: 'plan.propose', agent: 'planner', tier: 'T3' })).map((r) => r.name),
    ['review-t3-plan'],
  );
  assert.deepEqual(
    rulesFor(custom, event('plan.reviewed', { agent: 'reviewer', verdict: 'changes_requested' })).map((r) => r.name),
    ['revise-plan'],
  );
});
