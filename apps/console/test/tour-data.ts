import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defaultCatalog } from '@trimtab/connectors';
import { evaluate, parsePolicy } from '@trimtab/policy';
import { parsePipeline, PIPELINE_EVENTS } from '@trimtab/pipeline';

// Fixed synthetic data keeps the documentation reproducible without a running installation.
export const now = new Date('2026-12-10T14:00:00Z');
const ago = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const repo = 'example/fitness';
const headSha = hash('CSV export').slice(0, 40);
const actor = { type: 'human', id: 'morgan' };
const source = readFileSync('policies/default.yaml', 'utf8').replaceAll('\r\n', '\n');
const policy = parsePolicy(source);
const pipeline = parsePipeline(readFileSync('pipelines/customer-request.yaml', 'utf8'));
const version = { seq: 4, policyId: policy.id, version: policy.version, activatedAt: ago(320), activatedBy: actor, reason: 'Review external mail' };
const agents = [
  ['clarifier', 'Clarifies requests with customers.'], ['planner', 'Turns a request into an implementation plan.'],
  ['implementer', 'Implements an approved plan on a branch.'], ['reviewer', 'Checks plans and pull requests.'],
  ['release', 'Proposes a merge after review.'], ['qa-reviewer', 'Reviews the release checklist.'],
  ['issue-sync', 'Imports issues from the project board.'],
].map(([id, description]) => ({ id, description, status: 'active', createdAt: ago(14400) }));
const roles = agents.filter(agent => agent.id !== 'issue-sync');
const runtimes = [{ id: 'codex', name: 'Codex CLI' }, { id: 'claude-code', name: 'Claude Code' }]
  .map(runtime => ({ ...runtime, available: true, enabled: true, setUp: true }));
const runner = { enabled: true, roles, repos: [repo], runtimes, worksWith: roles.map(({ id }, index) => ({
  agentId: id, runtime: index % 2 ? 'claude-code' : 'codex', model: index % 2 ? 'sonnet' : 'gpt-5-codex',
})) };
const cases = [
  { id: 'request', number: 42, title: 'Share weekly training summaries', queuedCount: 1, stage: 'Clarification' },
  { id: 'export', number: 41, title: 'Export workout history as CSV', queuedCount: 1, stage: 'Code review' },
  { id: 'theme', number: 40, title: 'Remember the selected color theme', queuedCount: 0, stage: 'Release' },
  { id: 'mobile', number: 39, title: 'Repair the mobile date picker', queuedCount: 0, stage: 'Implementation', pipelinePaused: true },
  { id: 'policy', number: 38, title: 'Lower the daily model budget', queuedCount: 1, stage: 'Policy review' },
].map(item => ({ status: 'open', source: 'mail', actionCount: 5, createdAt: ago(60), lastActivityAt: ago(12),
  externalRef: 'FIT-' + item.number, failedCount: 0, pipelinePaused: false, ...item }));
const mail = {
  id: 'mail', type: 'mail.send', caseId: 'request', agentId: 'clarifier', status: 'queued', revision: 2,
  riskTier: 'T2', reason: 'Confirm the reporting period before the planner designs the weekly summary.',
  riskReason: 'Reaches the customer and cannot be taken back.', policyVersion: policy.version,
  target: { to: 'sam@example.com' }, payload: { subject: 'Your weekly training summary',
    body: 'Hi Sam,\n\nShould the summary cover Monday through Sunday, or the last seven days from the time you open it?\n\nThanks,\nThe Fitness team' },
  requestedBy: null, createdAt: ago(7), waitingForReview: false,
};
const revisedMail = { ...mail, amendment: { by: actor, at: ago(5), comment: 'Ask which week to use.',
  original: { target: mail.target, payload: { subject: mail.payload.subject, body: 'Would a Monday start work for you?' } } } };
const change = { ...mail, id: 'change', type: 'policy.change', caseId: 'policy', riskTier: 'T3', agentId: 'trimtab',
  reason: 'Reduce the daily model budget from $10 to $8 per agent while we trial the new workflow.',
  riskReason: 'Changing the active policy requires independent approval.', requestedBy: actor, revision: 1,
  target: { policy: policy.id }, payload: { replaces: 4, source: source.replace('usd: 10\n', 'usd: 8\n') }, createdAt: ago(4) };
const merge = { ...mail, id: 'merge', type: 'pr.merge', caseId: 'export', agentId: 'release', revision: 1,
  reason: 'Merge the reviewed CSV export into the main branch.', riskReason: 'A merge changes the shared branch.',
  target: { repo, pr: 17, base: 'main', headSha }, payload: { method: 'squash' }, waitingForReview: true, createdAt: ago(18) };
const pull = {
  id: 'csv', repo, number: 17, title: 'Export workouts as CSV', state: 'open', head: 'agent/csv-export',
  base: 'main', headSha, reviewedHeadSha: hash('previous').slice(0, 40), reviewStatus: 'pending_review',
  events: [], url: 'https://github.com/' + repo + '/pull/17', createdAt: ago(40), updatedAt: ago(14),
  reviewGate: { blocked: true, reason: 'The branch changed. Request a fresh review before merging.' },
};
const files = ['src/export.ts', 'test/export.test.ts', 'src/date.ts'].map((filename, i) => ({
  filename, status: 'modified', additions: [48, 36, 4][i], deletions: i + 1,
}));
const history = [
  ['pr.open', 'implementer', 'Open a draft pull request.', 'Close the pull request.'],
  ['git.push', 'implementer', 'Push the CSV writer and tests.', 'Restore the previous branch head.'],
  ['ticket.comment', 'planner', 'Link the implementation plan.', 'Delete the comment.'],
  ['mail.send', 'clarifier', 'Confirm the requested export fields.', 'Send a retraction to the recipient.'],
].map(([type, agentId, reason, how], i) => ({
  action: { ...mail, caseId: 'export', id: 'past-' + i, status: 'executed', type, reason, agentId, revision: 1,
    createdAt: ago(40 + i * 5), riskTier: i === 3 ? 'T2' : 'T1', target: i === 3 ? mail.target : { repo, branch: pull.head },
    decision: { by: i === 3 ? actor : { type: 'system', id: 'policy-engine' } },
    payload: {}, execution: { attempts: 1, finishedAt: ago(39 + i * 5),
      result: i === 0 ? { number: 17, url: pull.url } : { simulated: i === 2 } } },
  undo: { state: 'possible', how, restores: i !== 3, accepts: i === 3 ? ['body'] : [] },
}));
const events = [
  ['action.evaluated', 'policy-engine', 'merge'], ['action.proposed', 'release', 'merge'],
  ['action.executed', 'executor', 'past-0'], ['action.approved', 'policy-engine', 'past-0'],
  ['action.proposed', 'implementer', 'past-0'], ['action.executed', 'executor', 'past-1'],
  ['action.proposed', 'implementer', 'past-1'], ['case.opened', 'intake', 'export'],
].map(([eventType, id, key], index) => ({
  seq: 348 - index, id: 'event-' + index, caseId: 'export', eventType,
  actor: { type: ['policy-engine', 'executor'].includes(id ?? '') ? 'system' : 'agent', id },
  subject: { type: key === 'export' ? 'case' : 'action', id: key }, hash: hash('event-' + index),
  payload: key === 'export' ? { title: cases[1]?.title } : index < 2
    ? { type: 'pr.merge', tier: 'T2', decision: 'queue', reason: merge.riskReason, revision: 1 }
    : { type: index < 5 ? 'pr.open' : 'git.push' },
  policyVersion: policy.version, occurredAt: ago(18 + index * 6),
}));
const guideline = 'Confirm the reporting period before promising a delivery date.';
const baseMarkdown = '# Clarifier\n\nAsk concise questions about the requested change.';

export function tourResponses(): Record<string, unknown> {
  const catalog = defaultCatalog();
  return {
    '/catalog': catalog.specs().map(spec => ({
      ...spec, undo: catalog.undoMethod(spec.type), undoable: catalog.canUndo(spec.type),
      mode: spec.type === 'policy.change' ? 'internal' : spec.type.startsWith('pr.') ? 'real' : 'simulated',
    })),
    '/auth/session': { user: { displayName: 'Alex Taylor', role: 'admin', id: 'alex' }, tenant: { id: 'fitness', name: 'Fitness Studio' } },
    '/auth/tenants': [], '/incidents': [], '/switches': { halt: null, pipeline: null }, '/execution/holds': [],
    '/ready': { ready: true, issues: [] },
    '/outbox': [
      { type: 'ticket.comment', actionId: 'past-2', recordedAt: ago(49), caseId: 'export',
        summary: 'Link the implementation plan to FIT-41', target: { ticket: 'FIT-41' }, payload: { body: 'The plan is ready for review.' } },
      { type: 'mail.send', actionId: 'past-3', recordedAt: ago(54), caseId: 'export',
        summary: 'Confirm the export fields', target: mail.target, payload: { subject: 'Workout history export',
          body: 'Hi Sam,\n\nShould the CSV include each set and repetition, or just the total for each workout?\n\nThanks,\nThe Fitness team' } },
    ],
    '/audit/status': { state: 'current', checkedAt: ago(1), chain: { ok: true, checked: 348, lastSeq: 348, lastHash: hash('event-0'),
      anchorsChecked: 12, latestAnchor: { seq: 348, anchoredAt: ago(3), hash: hash('event-0') } } },
    '/audit': { entries: events }, '/cases': cases, '/actions': [revisedMail, change, merge],
    '/cockpit': { openIncidentsCount: 0, pausedAgents: [], activeRuns: [], recentRuns: [], spendTodayUsd: 3.2,
      dailyBudgetUsd: 10, metrics: { firstPassApprovalRate: 0.83, avgCycleTimeMinutes: 46, avgCostPerMergedPrUsd: 1.45 } },
    '/cases/request/messages': [], '/cases/request/actions': [revisedMail], '/cases/policy/messages': [], '/cases/policy/actions': [change],
    '/cases/export': cases[1], '/cases/export/actions': [merge, ...history.map(item => item.action)],
    '/cases/export/messages': [], '/cases/export/rollback': history, '/cases/export/runs': [],
    '/cases/export/pipeline': { stage: 'Code review', paused: null, triggers: [] },
    '/cases/export/artifacts': [
      { kind: 'pull_request', id: 'csv', label: repo + ' #17', url: pull.url, meta: { state: 'open' } },
      { kind: 'branch', id: 'csv-branch', label: pull.head, meta: { repo, branch: pull.head } },
    ], '/cases/export/verifications': [], '/cases/export/pull-requests': [pull],
    '/cases/export/delivery': { separate: true, events: [] },
    '/cases/theme': { ...cases[2], status: 'closed' }, '/cases/theme/actions': [], '/cases/theme/messages': [], '/cases/theme/runs': [],
    '/pull-requests/theme/inspect': { live: true, files: [], checks: [], commits: [], headSha: hash('theme').slice(0, 40) },
    '/cases/theme/artifacts': [], '/cases/theme/rollback': [], '/cases/theme/verifications': [],
    '/cases/theme/pipeline': { stage: 'Release', paused: null, triggers: [] },
    '/cases/theme/pull-requests': [{ ...pull, id: 'theme', number: 16, title: 'Remember the selected color theme',
      state: 'merged', head: 'agent/theme', url: 'https://github.com/' + repo + '/pull/16', headSha: hash('theme').slice(0, 40),
      reviewGate: { blocked: false }, reviewStatus: 'approved', reviewedHeadSha: hash('theme').slice(0, 40) }],
    '/cases/theme/delivery': { separate: true, events: ['tested', 'deployed', 'verified', 'delivered'].map(stage => ({
      stage, repo, environment: 'staging', pr: 16, commit: hash('theme').slice(0, 40), artifact: 'sha256:' + hash('artifact'),
    })) },
    '/incidents/repeat': { id: 'repeat', number: 7, title: 'Repeated requests to the same recipient', status: 'contained',
      summary: 'The clarifier proposed three messages to the same customer in five minutes. Check the conversation before resuming.',
      trigger: { kind: 'breaker', rule: 'same-action-again' }, agentId: 'clarifier', switch: { kind: 'agent', agentId: 'clarifier' },
      openedBy: { type: 'system', id: 'policy-engine' }, createdAt: ago(9), containedAt: ago(7),
      links: [{ type: 'case', id: 'request', caseId: 'request', label: 'TT-42 · Share weekly training summaries' }],
      notes: [{ id: 'note', author: actor, createdAt: ago(5), text: 'Checked the outbox. No duplicate messages were sent.' }] },
    '/pull-requests/csv/inspect': { pullRequest: pull, live: true, headSha, files, commits: [],
      checks: ['Lint', 'CSV export tests', 'Type check'].map((name, i) => ({
        id: i + 1, name, status: 'completed', conclusion: i === 1 ? 'failure' : 'success',
      })), checksOverall: 'failing', planScope: { revision: 3, outside: ['src/date.ts'] },
      protection: { blocker: 'CSV export tests must pass on the current commit.' } },
    '/agents': agents, '/runner': runner, '/agents/clarifier': agents[0],
    '/agents/clarifier/track-record': [{ type: 'mail.send', streak: { count: 4 }, ramp: { after: 10, proposal: null },
      approvedUnchanged: 12, amended: 2, rejected: 0, failed: 0, undone: 0, inIncident: 0 }],
    '/agents/clarifier/improvements': { hasRoleDefinition: true, patterns: [{
      actionType: 'mail.send', totalCount: 2, amendedCount: 2, rejectedCount: 0, amendedFields: ['body'], suggestedGuideline: guideline,
      examples: [41, 42].map(n => ({ actionId: 'a' + n, caseId: n === 41 ? 'export' : 'request', caseNumber: n, kind: 'amended' })),
    }], proposals: [{ id: 'proposal', status: 'pending', summary: 'Clarify reporting periods in customer replies',
      createdBy: actor, createdAt: ago(25), evidenceActionIds: ['a41', 'a42'], baseMarkdown,
      proposedMarkdown: baseMarkdown + '\n\n## Learned guidelines\n- ' + guideline }] },
    '/pipeline': { enabled: true, pipeline }, '/pipeline/catalog': PIPELINE_EVENTS,
    '/pipeline/preview': [{ rule: 'review-proposed-plan', agent: 'reviewer', context: [{ name: 'Engineering guidelines', version: 3, sha256: hash('project') }] }],
    '/setup': { connectors: [{ id: 'github', real: true, types: ['git.push', 'pr.open', 'pr.merge'] },
      { id: 'outbox', real: false, types: ['mail.send', 'ticket.comment'] }], areas: [] },
    '/config': { roles, pipeline: { ...pipeline, source: 'file', active: true, enabled: true }, runtimes: { providers: runtimes },
      system: { liveReload: true }, github: { enabled: true, source: 'console', hasToken: true, repos: [repo] },
      mail: { smtp: { source: 'environment' }, imap: {} }, n8n: { enabled: false, source: 'environment', types: [] } },
    '/policy': policy, '/policy/versions': [version], '/policy/versions/4': { ...version, source },
    '/policy/shadow-report': { enabled: false, totalEvaluated: 0, match: [], byAgentAndType: [], recent: [] },
    '/policy/catalog': { managedRoleIds: roles.map(role => role.id), activeAdminCount: 2, directActivationAllowed: false,
      actionTypes: [{ type: 'git.push', description: 'Push a branch', targetFields: ['repo', 'branch'],
        targetSchema: { properties: { repo: { type: 'string' }, branch: { type: 'string' } }, required: ['repo', 'branch'] } },
      { type: 'mail.send', description: 'Send mail', targetFields: ['to'], reversible: false }] },
    '/policy/check': { evaluation: evaluate(policy, { type: 'git.push', agentId: 'implementer', reversible: true,
      target: { repo, branch: 'agent/csv-export' } }), scope: 'branch matches agent/*', connectorId: 'github', simulated: false,
      limits: [{ match: 'git.push', used: 2, max: 30, per: 'hour', onExceed: 'queue' }], holds: [], missing: ['The repeat check needs the payload.'] },
    '/policy/validate': { valid: true, version: parsePolicy(source.replace('max: 30', 'max: 20')).version, warnings: [], shadowedRules: [] },
    '/policy/simulate': { activeVersion: policy.version, replayedCount: 31, unchangedCount: 30, incompleteCount: 1,
      newlyAllowed: 0, newlyDenied: 0, newlyQueued: 1, stricterCount: 1, looserCount: 0,
      incomplete: [{ actionId: 'early', type: 'git.push', caseId: 'export', reason: 'Historical usage was not recorded.' }],
      changed: [{ actionId: 'branch', agentId: 'implementer', caseId: 'export', type: 'git.push',
        current: { tier: 'T1', decision: 'allow', reason: 'The branch matches agent/*.' },
        candidate: { tier: 'T2', decision: 'queue', reason: 'The new hourly push limit requires review.' } }] },
  };
}
