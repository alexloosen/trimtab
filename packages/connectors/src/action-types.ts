import { undoTypeOf } from '@trimtab/core';
import type { ActionTypeSpec, JsonSchema, UndoMethod } from './connector.ts';

/**
 * The contract of every action type: what an agent must send. It belongs to the type, not to a
 * connector, so a real connector and the simulated outbox accept exactly the same proposals.
 */

const text = (maxLength = 500): JsonSchema => ({ type: 'string', minLength: 1, maxLength });
const email: JsonSchema = { type: 'string', pattern: '^[^@\\s]+@[^@\\s]+$', maxLength: 320 };
const object = (properties: Record<string, JsonSchema>, required: string[] = Object.keys(properties)): JsonSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const empty: JsonSchema = object({});
const UUID: JsonSchema = { type: 'string', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' };

const counter: JsonSchema = { type: 'integer', minimum: 1 };
const claimedAttempt = { runId: UUID, step: text(64), executionId: text(128), attempt: counter, requestRevision: counter };
export const WORKER_COMMANDS: readonly ActionTypeSpec[] = [
  { type: 'worker.stop', description: 'Ask this worker to stop at its next safe checkpoint.',
    target: object(claimedAttempt), payload: empty },
  { type: 'worker.release_lock', description: 'Ask the source to release only the reviewed lock version.',
    target: object({ ...claimedAttempt, label: text(64), version: counter, holdVersion: counter }), payload: empty },
];

/** The action types of the reference pipeline (see docs/concepts.md). */
export const ACTION_TYPES: readonly ActionTypeSpec[] = [
  {
    type: 'mail.read',
    description: 'Read a message from a mailbox.',
    target: object({ mailbox: text(200), messageId: text() }),
    payload: empty,
    readOnly: true,
  },
  {
    type: 'mail.draft',
    description: 'Save a draft reply without sending it.',
    target: object({ to: email, inReplyTo: text() }, ['to']),
    payload: object({ subject: text(300), body: text(20000) }),
  },
  {
    type: 'mail.send',
    description:
      'Send an email. Replies are threaded automatically into the case\'s conversation with this address; set inReplyTo only to answer a specific message.',
    target: object({ to: email, inReplyTo: text() }, ['to']),
    payload: object({ subject: text(300), body: text(20000) }),
  },
  {
    type: 'ticket.create',
    description: 'Create a ticket on a board.',
    target: object({ board: text(200) }),
    payload: object({ title: text(300), body: text(20000), labels: { type: 'array', items: text(100), maxItems: 20 } }, ['title']),
  },
  {
    type: 'ticket.comment',
    description: 'Comment on a ticket.',
    target: object({ board: text(200), ticket: text(100) }),
    payload: object({ body: text(20000) }),
  },
  {
    type: 'ticket.close',
    description: 'Close a ticket.',
    target: object({ board: text(200), ticket: text(100) }),
    payload: object({ resolution: text(2000) }, []),
  },
  {
    type: 'git.push',
    description:
      'Push a commit to a branch of a repository ("owner/name"). Commit in your working copy first and name the exact commit (full SHA); ' +
      'later commits are not pushed. Never forced: the branch must be new or an ancestor of the commit.',
    target: object({ repo: text(200), branch: text(250) }),
    payload: object({ commit: { type: 'string', pattern: '^[0-9a-f]{40}([0-9a-f]{24})?$' } }),
  },
  {
    type: 'pr.open',
    description: 'Open a pull request from a pushed branch (head) into base. It is opened as a draft unless draft is false.',
    target: object({ repo: text(200), base: text(250), head: text(250) }),
    payload: object({ title: text(300), body: text(20000), draft: { type: 'boolean' } }, ['title']),
  },
  {
    type: 'pr.comment',
    description: 'Comment on a pull request.',
    target: object({ repo: text(200), pr: { type: 'integer', minimum: 1 } }),
    payload: object({ body: text(20000) }),
  },
  {
    type: 'pr.review',
    description:
      'Submit a structured automated review verdict on a pull request ("approve" or "changes_requested") with a short summary and concise findings.',
    target: object({ repo: text(200), pr: { type: 'integer', minimum: 1 } }),
    payload: object(
      {
        verdict: { enum: ['approve', 'changes_requested'] },
        summary: text(1000),
        findings: { type: 'array', items: text(500), maxItems: 20 },
        commit: { type: 'string', pattern: '^[0-9a-f]{40}([0-9a-f]{24})?$' },
      },
      ['verdict', 'summary', 'commit'],
    ),
  },
  {
    type: 'pr.merge',
    description: 'Merge the reviewed head of a pull request into its specified base.',
    target: object({
      repo: text(200), pr: { type: 'integer', minimum: 1 }, base: text(255),
      headSha: { type: 'string', pattern: '^[0-9a-f]{40}([0-9a-f]{24})?$' },
    }),
    payload: object({ method: { enum: ['merge', 'squash', 'rebase'] } }, []),
  },
  {
    type: 'issue.comment',
    description: 'Comment on a GitHub issue.',
    target: object({ repo: text(200), issue: { type: 'integer', minimum: 1 } }),
    payload: object({ body: text(20000) }),
  },
  {
    type: 'issue.close',
    description: 'Close a GitHub issue, optionally posting a closing comment first.',
    target: object({ repo: text(200), issue: { type: 'integer', minimum: 1 } }),
    payload: object({ comment: text(20000) }, []),
  },
  {
    type: 'plan.propose',
    description:
      'Propose a structured implementation plan (summary, plan, tasks, plannedPaths, acceptanceCriteria, assumptions, outOfScope, guidelineChecks) for review before coding starts.',
    target: object({ case: text(200) }),
    payload: object(
      {
        summary: text(500),
        plan: text(20000),
        acceptanceCriteria: { type: 'array', items: text(500), maxItems: 30 },
        tasks: { type: 'array', items: text(500), maxItems: 30 },
        plannedPaths: { type: 'array', items: text(500), maxItems: 100 },
        assumptions: { type: 'array', items: text(500), maxItems: 20 },
        outOfScope: { type: 'array', items: text(500), maxItems: 20 },
        guidelineChecks: {
          type: 'array',
          maxItems: 20,
          items: object(
            {
              guideline: text(300),
              status: { enum: ['pass', 'concern', 'na'] },
              note: text(500),
            },
            ['guideline', 'status'],
          ),
        },
      },
      ['summary', 'plan'],
    ),
  },
  {
    type: 'plan.review',
    description:
      'Submit a structured automated review verdict on a proposed implementation plan ("approve" or "changes_requested") with a short summary and concise findings.',
    target: object({ case: text(200), planActionId: UUID, planRevision: { type: 'integer', minimum: 1 } }),
    payload: object(
      {
        verdict: { enum: ['approve', 'changes_requested'] },
        summary: text(1000),
        findings: { type: 'array', items: text(500), maxItems: 20 },
      },
      ['verdict', 'summary'],
    ),
  },
  {
    type: 'deploy.staging',
    description: 'Deploy a version to staging.',
    target: object({ app: text(200), environment: { const: 'staging' } }),
    payload: object({ version: text(100) }),
  },
  {
    type: 'deploy.production',
    description: 'Deploy a version to production.',
    target: object({ app: text(200), environment: { const: 'production' } }),
    payload: object({ version: text(100) }),
  },
  {
    type: 'crm.contact.update',
    description: 'Update fields of a customer contact.',
    target: object({ contact: text(320) }),
    payload: { type: 'object', minProperties: 1, maxProperties: 50 },
  },
  {
    type: 'payment.card.charge',
    description: 'Charge a payment card.',
    target: object({ provider: text(100) }),
    payload: object({ amountEur: { type: 'number', exclusiveMinimum: 0 } }),
  },
];

/**
 * Replacing the active policy (ADR 0019). Not one of the reference pipeline's types: Trimtab carries
 * it out itself, never simulated, so it is offered by Trimtab's own connector, not the outbox.
 */
export const POLICY_CHANGE: ActionTypeSpec = {
  type: 'policy.change',
  description: 'Replace the active policy with a new version.',
  target: object({ policy: text(100) }),
  payload: object(
    {
      source: text(200_000),
      /** The version it replaces; if another was activated meanwhile, the change fails instead. */
      replaces: { type: 'integer', minimum: 1 },
      summary: text(2000),
      /** Set when the trust ramp proposed it (ADR 0020): for whom, which type, and the approvals it rests on. */
      trustRamp: object({ agent: text(100), type: text(200), evidence: { type: 'array', items: UUID, maxItems: 1000 } }),
    },
    ['source', 'replaces', 'summary'],
  ),
};

/** The type that undoes another (ADR 0017): it names the action to undo, and whatever its method lets a person add. */
export function undoSpec(method: UndoMethod): ActionTypeSpec {
  return {
    type: undoTypeOf(method.type),
    description: `Undo a ${method.type} that was carried out: ${method.how.charAt(0).toLowerCase()}${method.how.slice(1)}.`,
    target: object({ actionId: UUID }),
    payload: method.payload ?? empty,
  };
}

/** What a person may add when undoing a sent mail: the retraction's text (ADR 0027). */
export const RETRACTION_PAYLOAD: JsonSchema = object({ body: text(20000) }, []);

/** The spec of one action type; throws for an unknown type (a programming error, not user input). */
export function actionType(type: string): ActionTypeSpec {
  const spec = ACTION_TYPES.find((candidate) => candidate.type === type);
  if (!spec) throw new Error(`Unknown action type ${type}`);
  return spec;
}
