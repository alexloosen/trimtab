import { PermissionError, TRIMTAB_AGENT_ID, ValidationError, type Action, type Actor, type WorkerReceipt,
  type WorkerRequest, type SourceObservation } from '@trimtab/core';
import { WORKER_COMMANDS, type Connector } from '@trimtab/connectors';
import { authorizeWorkerCommand, observeSource, prepareWorkerTarget, readWorkerCommand, recordWorkerReceipt,
  workerCommandReceipt, type Pool } from '@trimtab/db';
import type { ActionService } from './action-service.ts';
import type { AgentService, AuthenticatedAgent } from './agent-service.ts';
import type { ProjectAccess } from './project-access.ts';
import { requireSafeFields } from './data-boundary.ts';

export class WorkerCommandConnector implements Connector {
  readonly id = 'worker-commands';
  readonly actionTypes = WORKER_COMMANDS;
  readonly #pool: Pool;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  describe() {
    return { name: 'Worker commands', real: true, details: [{ label: 'Delivery', value: 'Collected by the reporting worker' }] };
  }

  execute(action: Action) {
    return authorizeWorkerCommand(this.#pool, action);
  }

  reconcile(action: Action) {
    return workerCommandReceipt(this.#pool, action.id);
  }
}

function reporter(caller: AuthenticatedAgent) {
  if (caller.run) throw new PermissionError('A registered reporting agent is required.');
  return caller.agent.id;
}

export class WorkerCommandService {
  readonly #pool: Pool;
  readonly #agents: AgentService;
  readonly #actions: ActionService;
  readonly #projects: ProjectAccess;

  constructor(pool: Pool, agents: AgentService, actions: ActionService, projects: ProjectAccess) {
    this.#pool = pool;
    this.#agents = agents;
    this.#actions = actions;
    this.#projects = projects;
  }

  async request(caseId: string, runId: string, input: WorkerRequest, by: Actor) {
    const reason = input.reason.trim();
    if (reason.length < (input.kind === 'stop' ? 1 : 12)) throw new ValidationError('Describe the reason and any source checks.');
    requireSafeFields(reason);
    if (this.#projects.restricted) await this.#projects.authorize(await this.#projects.human(by), 'approver', 'case', caseId);
    const target = await prepareWorkerTarget(this.#pool, caseId, runId, input);
    await this.#agents.ensureTrimtab();
    return this.#actions.proposeWorkerCommand({
      agentId: TRIMTAB_AGENT_ID, caseId, type: 'worker.' + input.kind, target, payload: {}, reason, requestedBy: by,
    });
  }

  read(caseId: string, runId: string, caller: AuthenticatedAgent) {
    return readWorkerCommand(this.#pool, caseId, runId, reporter(caller));
  }

  receive(caseId: string, runId: string, receipt: WorkerReceipt, caller: AuthenticatedAgent) {
    return recordWorkerReceipt(this.#pool, caseId, runId, reporter(caller), receipt);
  }

  observe(caseId: string, runId: string, input: SourceObservation, caller: AuthenticatedAgent) {
    requireSafeFields(...input.labels);
    return observeSource(this.#pool, caseId, runId, reporter(caller), input);
  }
}
