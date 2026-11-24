import {
  ConflictError,
  ValidationError,
  type Actor,
  type Incident,
  type IncidentDetail,
  type IncidentLink,
  type IncidentSwitch,
} from '@trimtab/core';
import { addIncidentNote, containIncident, getIncident, listIncidents, openIncident, resolveIncident, type Pool } from '@trimtab/db';
import type { SwitchService } from './switch-service.ts';

export interface OpenIncidentCommand {
  title: string;
  summary?: string;
  agentId?: string | null;
  caseIds?: string[];
  actionIds?: string[];
  runIds?: string[];
  /** Pause the agent right away (a kill switch, ADR 0014); the incident is then contained. */
  pauseAgent?: boolean;
  by: Actor;
}

const MAX_TITLE = 200;
const MAX_TEXT = 10_000;

function requireText(value: string, what: string, max: number): string {
  const text = value.trim();
  if (text === '') throw new ValidationError(`${what} is required`);
  if (text.length > max) throw new ValidationError(`${what} has at most ${max} characters`);
  return text;
}

/** Ignores that a switch is in the state we want already, e.g. because someone else released it first. */
async function idempotent(task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch (error) {
    if (!(error instanceof ConflictError)) throw error;
  }
}

/**
 * Incidents (ADR 0015): opened by people here, by circuit breakers in package 3. Resolving one can
 * release the kill switch it flipped, so the person who closes it also lets things run again.
 */
export class IncidentService {
  readonly #pool: Pool;
  readonly #switches: SwitchService;

  constructor(pool: Pool, switches: SwitchService) {
    this.#pool = pool;
    this.#switches = switches;
  }

  list(query: { unresolved?: boolean } = {}): Promise<Incident[]> {
    return listIncidents(this.#pool, query);
  }

  get(id: string): Promise<IncidentDetail> {
    return getIncident(this.#pool, id);
  }

  async open(command: OpenIncidentCommand): Promise<IncidentDetail> {
    const title = requireText(command.title, 'A title', MAX_TITLE);
    const summary = command.summary?.trim() ?? '';
    if (summary.length > MAX_TEXT) throw new ValidationError(`A summary has at most ${MAX_TEXT} characters`);
    const agentId = command.agentId ?? null;
    if (command.pauseAgent && !agentId) throw new ValidationError('Name the agent to pause');

    let flipped: IncidentSwitch | null = null;
    if (command.pauseAgent && agentId) {
      // Stop the damage before writing about it; an agent paused already stays as it is.
      const agent = await this.#switches.pauseAgent(agentId, title, command.by).catch((error: unknown) => {
        if (error instanceof ConflictError) return null;
        throw error;
      });
      if (agent) flipped = { kind: 'agent', agentId };
    }
    const links: { type: IncidentLink['type']; id: string }[] = [
      ...(command.caseIds ?? []).map((id) => ({ type: 'case' as const, id })),
      ...(command.actionIds ?? []).map((id) => ({ type: 'action' as const, id })),
      ...(command.runIds ?? []).map((id) => ({ type: 'run' as const, id })),
    ];
    const incident = await openIncident(this.#pool, { title, summary, trigger: { kind: 'person' }, agentId, switch: flipped, links, by: command.by });
    return this.get(incident.id);
  }

  async note(id: string, text: string, by: Actor): Promise<IncidentDetail> {
    await addIncidentNote(this.#pool, id, requireText(text, 'A note', MAX_TEXT), by);
    return this.get(id);
  }

  async contain(id: string, by: Actor): Promise<IncidentDetail> {
    await containIncident(this.#pool, id, by);
    return this.get(id);
  }

  /**
   * Resolves the incident with what was done. With `release`, the switch it flipped is released
   * first: the agent resumed, the pipeline resumed or the halt lifted.
   */
  async resolve(id: string, resolution: string, release: boolean, by: Actor): Promise<IncidentDetail> {
    const text = requireText(resolution, 'A resolution', MAX_TEXT);
    const incident = await this.get(id);
    if (incident.status === 'resolved') throw new ConflictError('This incident is resolved already');
    if (release && incident.switch) {
      const flipped = incident.switch;
      if (flipped.kind === 'agent') await idempotent(() => this.#switches.resumeAgent(flipped.agentId, by));
      if (flipped.kind === 'pipeline') await idempotent(() => this.#switches.resumePipeline(by));
      if (flipped.kind === 'halt') await idempotent(() => this.#switches.resume(by));
    }
    await resolveIncident(this.#pool, id, text, by);
    return this.get(id);
  }
}
