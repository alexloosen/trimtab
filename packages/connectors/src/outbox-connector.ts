import type { Action } from '@trimtab/core';
import { ACTION_TYPES, RETRACTION_PAYLOAD } from './action-types.ts';
import type { ActionTypeSpec, Connector, ConnectorDescription, ConnectorResult, ExecutionContext, UndoMethod } from './connector.ts';

const str = (value: unknown) => String(value ?? '');

/** One line per type, saying what would have happened. Types without one are reads: they change nothing. */
const SUMMARIES: Record<string, (action: Action) => string> = {
  'mail.draft': (a) => `Draft to ${str(a.target.to)}: ${str(a.payload.subject)}`,
  'mail.send': (a) => `Mail to ${str(a.target.to)}: ${str(a.payload.subject)}`,
  'ticket.create': (a) => `Ticket on ${str(a.target.board)}: ${str(a.payload.title)}`,
  'ticket.comment': (a) => `Comment on ${str(a.target.ticket)}`,
  'ticket.close': (a) => `Closed ${str(a.target.ticket)}`,
  'git.push': (a) => `Pushed ${str(a.payload.commit).slice(0, 7)} to ${str(a.target.repo)}:${str(a.target.branch)}`,
  'pr.open': (a) => `Pull request on ${str(a.target.repo)}: ${str(a.payload.title)}`,
  'pr.comment': (a) => `Comment on ${str(a.target.repo)}#${str(a.target.pr)}`,
  'pr.review': (a) => `Review (${str(a.payload.verdict)}) on ${str(a.target.repo)}#${str(a.target.pr)}: ${str(a.payload.summary)}`,
  'pr.merge': (a) => `Merged ${str(a.target.repo)}#${str(a.target.pr)}`,
  'issue.comment': (a) => `Comment on ${str(a.target.repo)}#${str(a.target.issue)}`,
  'issue.close': (a) => `Closed ${str(a.target.repo)}#${str(a.target.issue)}`,
  'plan.propose': (a) => `Plan for ${str(a.target.case)}: ${str(a.payload.summary)}`,
  'plan.review': (a) => `Plan review (${str(a.payload.verdict)}) for ${str(a.target.case)}: ${str(a.payload.summary)}`,
  'deploy.staging': (a) => `Deployed ${str(a.target.app)} ${str(a.payload.version)} to staging`,
  'deploy.production': (a) => `Deployed ${str(a.target.app)} ${str(a.payload.version)} to production`,
  'crm.contact.update': (a) => `Updated contact ${str(a.target.contact)}`,
  'payment.card.charge': (a) => `Charged ${str(a.payload.amountEur)} EUR via ${str(a.target.provider)}`,
};

/**
 * Undoing what can't be put back as it was: the real connectors answer these with a counter-action
 * (ADR 0027), and the simulation says the same, so a policy rates them alike in both.
 */
const COUNTER_ACTIONS: Record<string, { how: string; payload?: UndoMethod['payload'] }> = {
  'mail.send': { how: 'Sends a retraction in the same thread (simulated)', payload: RETRACTION_PAYLOAD },
  'pr.merge': { how: 'Pushes a commit that reverts the merge (simulated)' },
  'payment.card.charge': { how: 'Refunds the charge (simulated)' },
};

/**
 * Simulates action types: nothing leaves the building, but the outbox shows what would have.
 * Real connectors take over individual types; the outbox covers the rest (see defaultCatalog).
 */
export class OutboxConnector implements Connector {
  readonly id = 'outbox';
  readonly actionTypes: readonly ActionTypeSpec[];

  /** `except`: types a real connector carries out instead. */
  constructor(except: readonly string[] = []) {
    this.actionTypes = ACTION_TYPES.filter((spec) => !except.includes(spec.type));
  }

  describe(): ConnectorDescription {
    return {
      name: 'Outbox (simulated)',
      real: false,
      details: [{ label: 'Effect', value: 'Nothing leaves Trimtab: the outbox page shows what would have happened' }],
    };
  }

  /** Everything it records can be undone in the outbox; reads changed nothing to undo. */
  get undo(): readonly UndoMethod[] {
    return this.actionTypes
      .map((spec) => spec.type)
      .filter((type) => SUMMARIES[type] !== undefined)
      .map((type) => {
        const counter = COUNTER_ACTIONS[type];
        return counter ? { type, restores: false, ...counter } : { type, how: 'Records the undo in the outbox (simulated)', restores: true };
      });
  }

  async compensate(original: Action, context: ExecutionContext): Promise<ConnectorResult> {
    const summary = `Undid: ${SUMMARIES[original.type]?.(original) ?? original.type}`;
    await context.recordInOutbox(summary);
    return { simulated: true, summary };
  }

  async execute(action: Action, context: ExecutionContext): Promise<ConnectorResult> {
    const summarize = SUMMARIES[action.type];
    if (!summarize) return { simulated: true, summary: 'Read-only: nothing changed.' };
    const summary = summarize(action);
    await context.recordInOutbox(summary);
    return { simulated: true, summary };
  }
}
