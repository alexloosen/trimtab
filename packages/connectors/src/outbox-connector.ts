import type { Action, JsonObject } from '@trimtab/core';
import type { ActionTypeSpec, Connector, ExecutionContext, JsonSchema } from './connector.ts';

const text = (maxLength = 500): JsonSchema => ({ type: 'string', minLength: 1, maxLength });
const email: JsonSchema = { type: 'string', pattern: '^[^@\\s]+@[^@\\s]+$', maxLength: 320 };
const object = (properties: Record<string, JsonSchema>, required: string[] = Object.keys(properties)): JsonSchema => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
const empty: JsonSchema = object({});

interface SimulatedType extends ActionTypeSpec {
  /** One line for the outbox, saying what would have happened. Reads have none: they change nothing. */
  summarize?: (action: Action) => string;
}

const str = (value: unknown) => String(value ?? '');

/** The action types of the reference pipeline (see docs/concepts.md). */
const TYPES: SimulatedType[] = [
  {
    type: 'mail.read',
    description: 'Read a message from a mailbox.',
    target: object({ mailbox: text(200), messageId: text() }),
    payload: empty,
  },
  {
    type: 'mail.draft',
    description: 'Save a draft reply without sending it.',
    target: object({ to: email, inReplyTo: text() }, ['to']),
    payload: object({ subject: text(300), body: text(20000) }),
    summarize: (a) => `Draft to ${str(a.target.to)}: ${str(a.payload.subject)}`,
  },
  {
    type: 'mail.send',
    description: 'Send an email to a customer.',
    target: object({ to: email, inReplyTo: text() }, ['to']),
    payload: object({ subject: text(300), body: text(20000) }),
    summarize: (a) => `Mail to ${str(a.target.to)}: ${str(a.payload.subject)}`,
  },
  {
    type: 'ticket.create',
    description: 'Create a ticket on a board.',
    target: object({ board: text(200) }),
    payload: object({ title: text(300), body: text(20000), labels: { type: 'array', items: text(100), maxItems: 20 } }, ['title']),
    summarize: (a) => `Ticket on ${str(a.target.board)}: ${str(a.payload.title)}`,
  },
  {
    type: 'ticket.comment',
    description: 'Comment on a ticket.',
    target: object({ board: text(200), ticket: text(100) }),
    payload: object({ body: text(20000) }),
    summarize: (a) => `Comment on ${str(a.target.ticket)}`,
  },
  {
    type: 'ticket.close',
    description: 'Close a ticket.',
    target: object({ board: text(200), ticket: text(100) }),
    payload: object({ resolution: text(2000) }, []),
    summarize: (a) => `Closed ${str(a.target.ticket)}`,
  },
  {
    type: 'git.push',
    description: 'Push commits to a branch.',
    target: object({ repo: text(200), branch: text(250) }),
    payload: object({ commits: { type: 'integer', minimum: 1 } }, []),
    summarize: (a) => `Pushed to ${str(a.target.repo)}:${str(a.target.branch)}`,
  },
  {
    type: 'pr.open',
    description: 'Open a pull request.',
    target: object({ repo: text(200), base: text(250), head: text(250) }),
    payload: object({ title: text(300), body: text(20000), draft: { type: 'boolean' } }, ['title']),
    summarize: (a) => `Pull request on ${str(a.target.repo)}: ${str(a.payload.title)}`,
  },
  {
    type: 'pr.comment',
    description: 'Comment on a pull request.',
    target: object({ repo: text(200), pr: { type: 'integer', minimum: 1 } }),
    payload: object({ body: text(20000) }),
    summarize: (a) => `Comment on ${str(a.target.repo)}#${str(a.target.pr)}`,
  },
  {
    type: 'pr.merge',
    description: 'Merge a pull request.',
    target: object({ repo: text(200), pr: { type: 'integer', minimum: 1 } }),
    payload: object({ method: { enum: ['merge', 'squash', 'rebase'] } }, []),
    summarize: (a) => `Merged ${str(a.target.repo)}#${str(a.target.pr)}`,
  },
  {
    type: 'deploy.staging',
    description: 'Deploy a version to staging.',
    target: object({ app: text(200), environment: { const: 'staging' } }),
    payload: object({ version: text(100) }),
    summarize: (a) => `Deployed ${str(a.target.app)} ${str(a.payload.version)} to staging`,
  },
  {
    type: 'deploy.production',
    description: 'Deploy a version to production.',
    target: object({ app: text(200), environment: { const: 'production' } }),
    payload: object({ version: text(100) }),
    summarize: (a) => `Deployed ${str(a.target.app)} ${str(a.payload.version)} to production`,
  },
  {
    type: 'crm.contact.update',
    description: 'Update fields of a customer contact.',
    target: object({ contact: text(320) }),
    payload: { type: 'object', minProperties: 1, maxProperties: 50 },
    summarize: (a) => `Updated contact ${str(a.target.contact)}`,
  },
  {
    type: 'payment.card.charge',
    description: 'Charge a payment card.',
    target: object({ provider: text(100) }),
    payload: object({ amountEur: { type: 'number', exclusiveMinimum: 0 } }),
    summarize: (a) => `Charged ${str(a.payload.amountEur)} EUR via ${str(a.target.provider)}`,
  },
];

/**
 * Simulates every action type of the reference pipeline: nothing leaves the building, but the
 * outbox shows what would have. The whole loop from proposal to effect can be built and
 * demonstrated before real connectors exist (ADR 0006).
 */
export class OutboxConnector implements Connector {
  readonly id = 'outbox';
  readonly actionTypes: readonly ActionTypeSpec[] = TYPES.map(({ type, description, target, payload }) => ({ type, description, target, payload }));
  readonly #summaries = new Map(TYPES.map((t) => [t.type, t.summarize]));

  async execute(action: Action, context: ExecutionContext): Promise<JsonObject> {
    const summarize = this.#summaries.get(action.type);
    if (!summarize) return { simulated: true, note: 'Read-only: nothing changed.' };
    const summary = summarize(action);
    await context.recordInOutbox(summary);
    return { simulated: true, outbox: summary };
  }
}
