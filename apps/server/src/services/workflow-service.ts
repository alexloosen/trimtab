import { randomUUID } from 'node:crypto';
import {
  ConflictError, PermissionError, ValidationError, WORKFLOW_WEBHOOK, WORKFLOW_WRITE, selectedFields, validateMapping, workflowInput,
  type Actor, type WorkflowConnection, type WorkflowEvent, type WorkflowMapping,
} from '@trimtab/core';
import {
  changeWorkflow, claimExternalStep, createWorkflow, getWorkflow, listWorkflows, recordExternalRun, recordWorkflowReceipt,
  workflowAttempt, type Pool,
} from '@trimtab/db';
import type { ActionService } from './action-service.ts';
import type { AuthenticatedAgent } from './agent-service.ts';
import type { CallbackSender } from './callback-service.ts';
import type { CaseService } from './case-service.ts';

export interface WorkflowStart {
  execution: string;
  workflow: string;
  data: Record<string, unknown>;
}

export interface WorkflowReport {
  runId: string;
  event: WorkflowEvent;
  sequence: number;
}

function reporter(caller: AuthenticatedAgent): Actor {
  if (caller.run) throw new PermissionError('Use the workflow’s registered reporting credential.');
  return { type: 'agent', id: caller.agent.id };
}

export class WorkflowService {
  readonly #pool: Pool;
  readonly #cases: CaseService;
  readonly #actions: ActionService;
  readonly #sender: CallbackSender | null;

  constructor(pool: Pool, cases: CaseService, actions: ActionService, sender: CallbackSender | null) {
    this.#pool = pool;
    this.#cases = cases;
    this.#actions = actions;
    this.#sender = sender;
  }

  list() {
    return listWorkflows(this.#pool);
  }

  create(mapping: WorkflowMapping, actor: Actor) {
    validateMapping(mapping);
    return createWorkflow(this.#pool, mapping, actor);
  }

  async addApproval(id: string, write: NonNullable<WorkflowMapping['write']>, by: Actor) {
    validateMapping({ ...await getWorkflow(this.#pool, id), write });
    return changeWorkflow(this.#pool, id, { kind: 'approval_added', write }, by);
  }

  async #owned(id: string, caller: AuthenticatedAgent) {
    const actor = reporter(caller);
    const workflow = await getWorkflow(this.#pool, id);
    if (workflow.reporterId !== actor.id) throw new PermissionError('Use the assigned reporter’s credential.');
    if (workflow.status === 'disconnected') throw new ConflictError('This workflow is disconnected.');
    return workflow;
  }

  async probe(id: string, caller: AuthenticatedAgent) {
    await this.#owned(id, caller);
    const connection = await changeWorkflow(this.#pool, id, { kind: 'verified' }, reporter(caller));
    return { verified: true, connectionId: id, status: connection.status };
  }

  disconnect(id: string, by: Actor, reconnect: boolean) {
    return changeWorkflow(this.#pool, id, { kind: reconnect ? 'reconnected' : 'disconnected' }, by);
  }

  async enable(id: string, by: Actor) {
    const connection = await getWorkflow(this.#pool, id);
    if (!connection.write || !['awaiting_executor', 'enabled'].includes(connection.status)) {
      throw new ConflictError('Run the delivery check with this workflow’s credential first.');
    }
    const sender = this.#sender;
    const origin = sender?.origin;
    if (!origin || !sender?.guidedExecutor) {
      throw new ConflictError('In Integrations, enable n8n with a header token and the guided test ledger action.');
    }
    const challenge = randomUUID();
    try {
      const result = await sender.post(origin + WORKFLOW_WEBHOOK, { event: 'probe', connectionId: id, challenge });
      if (!result || typeof result !== 'object' || !('challenge' in result) || result.challenge !== challenge) {
        throw new Error('Unconfirmed return path');
      }
    } catch {
      const message = 'Executor check failed. Check HTTPS, the published webhook and its header credential.';
      await changeWorkflow(this.#pool, id, { kind: 'executor_failed', message }, by);
      throw new ConflictError(message);
    }
    return changeWorkflow(this.#pool, id, { kind: 'enabled', origin }, by);
  }

  #assertEnabled(connection: WorkflowConnection) {
    if (connection.status === 'observing') return;
    if (connection.status !== 'enabled' || !this.#sender?.guidedExecutor || this.#sender.origin !== connection.executorOrigin) {
      throw new ConflictError('Verify delivery and the current executor before starting the workflow.');
    }
  }

  async start(id: string, start: WorkflowStart, caller: AuthenticatedAgent) {
    const connection = await this.#owned(id, caller);
    this.#assertEnabled(connection);
    const actor = reporter(caller);
    let input;
    try {
      if (Object.keys(start.data).some(key => !selectedFields(connection).includes(key))) {
        throw new ValidationError('Send only the fields selected in Settings.');
      }
      input = workflowInput(connection, start.data);
    } catch (error) {
      if (error instanceof ValidationError) await changeWorkflow(this.#pool, id, { kind: 'issue', message: error.message }, actor);
      throw error;
    }
    const opened = await this.#cases.open({
      title: input.title, source: connection.name, externalRef: `workflow:${id}:${input.reference}`, url: input.url, openedBy: actor,
    });
    const caseId = opened.case.id;
    const executionId = 'n8n:' + start.execution;
    const workflowId = start.workflow;
    const binding = { connectionId: id, input };
    if (connection.write && input.revision) {
      const claim = await claimExternalStep(this.#pool, caseId, actor.id, {
        step: 'workflow.' + id, requestRevision: input.revision, executionId, attempt: 1, workflowId,
      }, binding);
      return { caseId, ...claim };
    }
    const saved = await recordExternalRun(this.#pool, caseId, actor.id, {
      executionId, attempt: 1, sequence: 1, status: 'running', stage: 'Workflow started', details: { workflowId },
    }, binding);
    return { caseId, externalRunId: saved.id, outcome: saved.recorded ? 'start' : 'already_reported' };
  }

  async report(id: string, report: WorkflowReport, caller: AuthenticatedAgent) {
    const connection = await this.#owned(id, caller);
    const run = await workflowAttempt(this.#pool, id, report.runId);
    if (connection.write && report.event === 'succeeded' && !(run.status === 'executed' && run.receipt)) {
      throw new ConflictError('The selected write has no confirmed result.');
    }
    const stages = { progress: 'Processing', waiting: connection.write?.step ?? 'Waiting for input',
      succeeded: 'Finished', failed: 'Workflow error', cancelled: 'Stopped without a write' };
    return recordExternalRun(this.#pool, run.case_id, connection.reporterId, {
      executionId: run.execution_id, attempt: 1, sequence: report.sequence,
      status: report.event === 'progress' ? 'running' : report.event,
      stage: stages[report.event], details: { workflowId: run.details.workflowId },
    }, undefined, report.event);
  }

  async propose(id: string, runId: string, caller: AuthenticatedAgent) {
    const connection = await this.#owned(id, caller);
    this.#assertEnabled(connection);
    const write = connection.write;
    const run = await workflowAttempt(this.#pool, id, runId);
    const { reference, fields, amount, revision } = run.input;
    if (!write || amount === undefined || !revision || !connection.executorOrigin) {
      throw new PermissionError('Observe connections cannot propose a guided write.');
    }
    if (run.action_id) return { actionId: run.action_id, status: run.status };
    const action = await this.#actions.proposeWorkflow({
      agentId: connection.reporterId, caseId: run.case_id, externalRunId: runId, type: WORKFLOW_WRITE,
      target: { connectionId: id, step: write.step, reference },
      payload: { amount, revision, fields, executorOrigin: connection.executorOrigin,
        expiresAt: new Date(Date.now() + write.timeoutMinutes * 60_000).toISOString() },
      reason: `${write.step} for ${reference}, revision ${revision}. Amount ${amount}. Approval required above ${write.threshold}. Test ledger only.`,
    }, id, write.threshold);
    return { actionId: action.id, status: action.status };
  }

  receipt(actionId: string, caller: AuthenticatedAgent) {
    return recordWorkflowReceipt(this.#pool, actionId, reporter(caller).id);
  }
}
