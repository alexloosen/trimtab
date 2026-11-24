import type { Action } from '@trimtab/core';
import { ACTION_TYPES } from './action-types.ts';
import type { ActionTypeSpec, Connector, ConnectorResult, ExecutionContext } from './connector.ts';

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
  'pr.merge': (a) => `Merged ${str(a.target.repo)}#${str(a.target.pr)}`,
  'deploy.staging': (a) => `Deployed ${str(a.target.app)} ${str(a.payload.version)} to staging`,
  'deploy.production': (a) => `Deployed ${str(a.target.app)} ${str(a.payload.version)} to production`,
  'crm.contact.update': (a) => `Updated contact ${str(a.target.contact)}`,
  'payment.card.charge': (a) => `Charged ${str(a.payload.amountEur)} EUR via ${str(a.target.provider)}`,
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

  /** Everything it records can be undone in the outbox; reads changed nothing to undo. */
  get undoableTypes(): readonly string[] {
    return this.actionTypes.map((spec) => spec.type).filter((type) => SUMMARIES[type] !== undefined);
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
