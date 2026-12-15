import {
  ConflictError, DOCKER_STAGING, PermissionError, ValidationError, WORKFLOW_WRITE,
  type Actor, type StepSelectionInput, type WorkflowStep, type WorkflowStepOverview,
} from '@trimtab/core';
import { N8nDiscovery } from '@trimtab/connectors';
import {
  changeWorkflowStep, claimExternalStep, createWorkflowStep, getWorkflowStep, listWorkflowSteps, recordExternalRun, type Pool,
} from '@trimtab/db';
import type { Config } from '../config.ts';
import type { ActionService } from './action-service.ts';
import type { AuthenticatedAgent } from './agent-service.ts';
import type { CaseService } from './case-service.ts';
import { requireSafeFields } from './data-boundary.ts';
import type { SetupService } from './setup-service.ts';

export interface StepStart {
  externalRef: string;
  title: string;
  execution: string;
  workflow: string;
  requestRevision?: number;
}

const changed = () => new ConflictError('The n8n workflow changed. Review it in discovery and test the connection again.');

export class WorkflowStepService {
  readonly #pool: Pool;
  readonly #cases: CaseService;
  readonly #setup: SetupService;
  readonly #actions: ActionService;
  readonly #settings: Config['n8nDiscovery'];

  constructor(pool: Pool, cases: CaseService, setup: SetupService, actions: ActionService, settings: Config['n8nDiscovery']) {
    this.#pool = pool;
    this.#cases = cases;
    this.#setup = setup;
    this.#actions = actions;
    this.#settings = settings;
  }

  #reader() {
    if (!this.#settings) throw new ConflictError('Configure read-only n8n discovery on the server first.');
    return new N8nDiscovery(this.#settings);
  }

  async #writes() {
    const connectors = await this.#setup.connectors();
    return connectors.filter(c => c.real && !['policy', 'worker-commands', DOCKER_STAGING].includes(c.id))
      .flatMap(c => c.types).filter(t => !t.readOnly && t.type !== WORKFLOW_WRITE && !this.#actions.shadows(t.type));
  }

  async #checkMode(input: StepSelectionInput) {
    if (input.mode !== 'govern') {
      if (input.actionType !== undefined) throw new ValidationError('Only a governed write can select an action type.');
      return;
    }
    const match = (await this.#writes()).find(t => t.type === input.actionType);
    if (!match) throw new ValidationError('Choose a write with a real connector outside Shadow Mode.');
    if (match.grantedTo && !match.grantedTo.includes(input.reporterId)) {
      throw new PermissionError('The active policy does not grant this action type to the selected reporter.');
    }
  }

  async overview(): Promise<WorkflowStepOverview> {
    return { configured: !!this.#settings, actionTypes: (await this.#writes()).map(t => t.type).sort(),
      links: await listWorkflowSteps(this.#pool) };
  }

  discover() {
    return this.#reader().list();
  }

  async select(input: StepSelectionInput, by: Actor) {
    const { workflowId, revision, nodeId, reporterId, step, mode, actionType } = input;
    requireSafeFields(step);
    if (step.startsWith('workflow.')) throw new ValidationError('Choose a step outside the reserved workflow. prefix.');
    await this.#checkMode(input);
    const workflow = await this.#reader().get(workflowId);
    const node = workflow.nodes.find(n => n.id === nodeId);
    if (!node || revision !== workflow.revision) throw changed();
    if (node.role === 'trigger' && mode !== 'observe') throw new ValidationError('A trigger can only be observed.');
    return createWorkflowStep(this.#pool, {
      workflowId, revision, nodeId, reporterId, step, mode, ...(actionType && { actionType }), node, workflowName: workflow.name,
    }, by);
  }

  async #owned(id: string, caller: AuthenticatedAgent) {
    const link = await getWorkflowStep(this.#pool, id);
    if (caller.run || caller.agent.id !== link.reporterId || !caller.agent.tokenCreatedAt) {
      throw new PermissionError('Use the registered credential of the selected reporter.');
    }
    return { link, credentialAt: caller.agent.tokenCreatedAt, by: { type: 'agent', id: caller.agent.id } as const };
  }

  async #verify(link: WorkflowStep, testing = false) {
    await this.#checkMode(link);
    const workflow = await this.#reader().get(link.workflowId);
    const node = workflow.nodes.find(n => n.identity === link.node.identity);
    // Inserting the helper or disabling the old write changes the parent revision. Only a new
    // credential test can pick up that change, and the admin must then activate that exact revision.
    if (!node || node.name !== link.node.name || node.role !== link.node.role || workflow.name !== link.workflowName ||
        (!testing && workflow.revision !== link.revision)) throw changed();
    if (link.mode === 'govern' && !node.disabled) {
      throw new ConflictError('Disable the selected direct write in n8n before testing its replacement.');
    }
    return { revision: workflow.revision, node };
  }

  async probe(id: string, caller: AuthenticatedAgent) {
    const { link, credentialAt, by } = await this.#owned(id, caller);
    if (link.status === 'disconnected') throw new ConflictError('This step is disconnected.');
    const checked = await this.#verify(link, true);
    await changeWorkflowStep(this.#pool, id, link.version, { kind: 'tested', credentialAt, ...checked }, by);
    return { verified: true, reporterId: by.id, step: link.step, revision: checked.revision };
  }

  async activate(id: string, version: number, by: Actor) {
    const link = await getWorkflowStep(this.#pool, id);
    if (link.status !== 'tested' || link.version !== version) throw new ConflictError('Test this connection before activation.');
    await this.#verify(link);
    return changeWorkflowStep(this.#pool, id, version, { kind: 'active' }, by);
  }

  disconnect(id: string, version: number, by: Actor) {
    return changeWorkflowStep(this.#pool, id, version, { kind: 'disconnected' }, by);
  }

  async start(id: string, input: StepStart, caller: AuthenticatedAgent) {
    const { link, by } = await this.#owned(id, caller);
    if (link.status !== 'active') throw new ConflictError('Test and activate this connection before use.');
    if (input.workflow !== link.workflowId) throw new PermissionError('Use the selected parent workflow.');
    if (!input.title.trim() || !input.externalRef.trim() || input.externalRef !== input.externalRef.trim()) {
      throw new ValidationError('Send a ticket reference and title without surrounding whitespace.');
    }
    const requestRevision = input.requestRevision ?? 0;
    if (link.mode !== 'observe' && !requestRevision) throw new ValidationError('A controlled step needs a positive request revision.');
    requireSafeFields(input.externalRef, input.title);
    await this.#verify(link);
    const opened = await this.#cases.open({ externalRef: input.externalRef, title: input.title, source: 'n8n', openedBy: by });
    const caseId = opened.case.id;
    // Multiple steps of one parent execution each have their own attempt and sequence.
    const executionId = 'n8n:' + input.execution + ':step:' + link.id;
    const workflowId = link.workflowId;
    const binding = { linkId: link.id, version: link.version };
    const run = { caseId, executionId, workflowId };
    if (link.mode === 'observe') {
      const report = await recordExternalRun(this.#pool, caseId, by.id, {
        executionId, attempt: 1, sequence: 1, status: 'running', stage: link.step, details: { workflowId },
      }, binding);
      if (!report.recorded) return { outcome: 'already_reported' };
      return { outcome: 'observed', run: { ...run, externalRunId: report.id } };
    }
    const claim = await claimExternalStep(this.#pool, caseId, by.id, {
      executionId, workflowId, attempt: 1, step: link.step, requestRevision,
    }, binding);
    return claim.outcome === 'start'
      ? { outcome: 'start', run: { ...run, externalRunId: claim.externalRunId } } : { outcome: claim.outcome };
  }
}
