import {
  answeredFeature, ConflictError, PermissionError, redactSensitiveText, TRIAGE_REPLY, ValidationError, type Actor, type Case,
} from '@trimtab/core';
import type { N8nConnector } from '@trimtab/connectors';
import { getAction, getCase, observeTicket, pendingResolutions, reopenCase, type Pool } from '@trimtab/db';
import type { AgentService } from './agent-service.ts';
import type { ActionService } from './action-service.ts';
import type { ProjectAccess } from './project-access.ts';

const automation: Actor = { type: 'system', id: 'ticket-resolution' };
const missingStatus = 'No unique closed status for this list.';

export class TicketService {
  readonly #pool: Pool;
  readonly #connector?: N8nConnector;
  readonly #agents: AgentService;
  readonly #actions: ActionService;
  readonly #projects: ProjectAccess;

  constructor(pool: Pool, agents: AgentService, actions: ActionService, projects: ProjectAccess, connector?: N8nConnector) {
    this.#pool = pool;
    this.#agents = agents;
    this.#actions = actions;
    this.#projects = projects;
    this.#connector = connector;
  }

  async #authorize(id: string, by: Actor) {
    if (by.type !== 'human') throw new PermissionError('An approver must review this ticket.');
    if (this.#projects.restricted) await this.#projects.authorize(await this.#projects.human(by), 'approver', 'case', id);
  }

  async refresh(id: string, by: Actor) {
    await this.#authorize(id, by);
    await this.#observe(await getCase(this.#pool, id), by);
    return getCase(this.#pool, id);
  }

  async reopen(id: string, actionId: string, by: Actor) {
    await this.#authorize(id, by);
    await reopenCase(this.#pool, id, actionId, by);
    return getCase(this.#pool, id);
  }

  async #observe(item: Case, by: Actor) {
    const taskId = /^clickup:([a-zA-Z0-9]{1,100})$/.exec(item.externalRef ?? '')?.[1];
    if (!taskId) throw new ValidationError('Link a ClickUp task before checking status.');
    if (!this.#connector?.ticketClosure) throw new ConflictError('Connect the ClickUp status and closure workflow first.');
    const snapshot = await this.#connector.observeTicket(taskId).catch(async () => {
      const issue = 'ClickUp status unconfirmed. Check the connection and ticket before retrying.';
      if (by.type === 'human') await observeTicket(this.#pool, item, by, null, issue);
      throw new ConflictError(issue);
    });
    const observation = await observeTicket(this.#pool, item, by, snapshot, snapshot.closeStatus ? null : missingStatus);
    if (!observation) throw new ConflictError('Check the current ticket.');
    return observation;
  }

  async review(id: string, replyId: string, version: string, by: Actor) {
    await this.#authorize(id, by);
    const item = await getCase(this.#pool, id);
    if (!item.ticket || item.ticket.version !== version) throw new ConflictError('Check the current ticket before closing.');
    const receipt = await this.#checkReply(item, replyId, by);
    const source = await this.#observe(item, by);
    return this.#reserve(item, replyId, by, receipt, source);
  }

  async #checkReply(item: Case, replyId: string, by: Actor) {
    const reply = await getAction(this.#pool, replyId);
    const result = reply.execution?.result;
    if (reply.caseId !== item.id || reply.type !== TRIAGE_REPLY || reply.status !== 'executed' ||
        reply.execution?.connectorId !== 'n8n' || reply.payload.kind !== 'feature' ||
        item.externalRef !== 'clickup:' + String(reply.target.taskId) || result?.simulated ||
        typeof result?.commentId !== 'string' || !result.commentId.trim()) {
      throw new ConflictError('A real answer with a comment receipt on this feature request is required.');
    }
    const automatic = by.type === 'system';
    if (automatic && !answeredFeature(reply)) throw new ConflictError('Review the triage answer before requesting closure.');
    return { requestRevision: reply.payload.requestRevision, version: result.ticketVersion };
  }

  async #reserve(item: Case, replyId: string, by: Actor, receipt: { requestRevision: unknown; version: unknown },
    source: NonNullable<Case['ticket']>) {
    const automatic = by.type === 'system';
    if (!source.closeStatus) throw new ConflictError(missingStatus);
    if (source.requestRevision !== (item.requestRevision ?? 1) ||
        (automatic && (receipt.requestRevision !== source.requestRevision || receipt.version !== source.version)) ||
        (!automatic && (source.version !== item.ticket?.version || source.listId !== item.ticket.listId ||
          source.closeStatus !== item.ticket.closeStatus))) {
      throw new ConflictError('The ticket, request revision or closed status changed. Review the current ticket.');
    }
    await this.#agents.ensureTrimtab();
    const { taskId, listId, requestRevision, version, closeStatus } = source;
    return this.#actions.proposeTicketClose(item.id, { replyId, taskId, listId, requestRevision, version, closeStatus }, by);
  }

  async followUp() {
    for (const { case_id, id } of await pendingResolutions(this.#pool)) {
      let item = await getCase(this.#pool, case_id);
      if (item.status !== 'open') continue;
      try {
        const receipt = await this.#checkReply(item, id, automation);
        const ticket = await this.#observe(item, automation);
        item = { ...item, ticket };
        await this.#reserve(item, id, automation, receipt, ticket);
      } catch (error) {
        if (!(error instanceof ConflictError || error instanceof PermissionError || error instanceof ValidationError)) throw error;
        await observeTicket(this.#pool, item, automation, null, redactSensitiveText(error.message));
      }
    }
  }
}
