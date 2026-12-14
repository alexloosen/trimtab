import {
  ConflictError,
  incidentReference,
  POSTMORTEM_SECTIONS,
  postmortemMarkdown,
  redactSensitiveText,
  ValidationError,
  type Action,
  type Actor,
  type AuditEntry,
  type Incident,
  type IncidentDetail,
  type IncidentLink,
  type IncidentSwitch,
  type PostmortemText,
} from '@trimtab/core';
import {
  addIncidentNote,
  containIncident,
  getIncident,
  incidentAuditTrail,
  linkToIncident,
  listIncidents,
  openIncident,
  resolveIncident,
  writePostmortem,
  type Pool,
} from '@trimtab/db';
import type { PolicyChangeService } from './policy-change-service.ts';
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
  return redactSensitiveText(text);
}

/** Ignores that a switch is in the state we want already, e.g. because someone else released it first. */
async function idempotent(task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch (error) {
    if (!(error instanceof ConflictError)) throw error;
  }
}

/** One line of a drafted timeline: when, who, and what happened. */
function timelineLine(entry: AuditEntry): string {
  // The action type for proposals, the decision for evaluations: enough to follow what happened.
  const detail = entry.payload.type ?? entry.payload.decision;
  const what = typeof detail === 'string' ? ` ${detail}` : '';
  return `${entry.occurredAt.slice(0, 16).replace('T', ' ')}  ${entry.actor.id}: ${entry.eventType}${what}`;
}

/**
 * Incidents (ADR 0015): opened by people or by circuit breakers and budgets. Resolving one can
 * release the kill switch it flipped, so the person who closes it also lets things run again.
 * Afterwards a postmortem says what happened and what changes, which can be a policy change.
 */
export class IncidentService {
  readonly #pool: Pool;
  readonly #switches: SwitchService;
  readonly #policyChanges: PolicyChangeService;

  constructor(pool: Pool, switches: SwitchService, policyChanges: PolicyChangeService) {
    this.#pool = pool;
    this.#switches = switches;
    this.#policyChanges = policyChanges;
  }

  list(query: { unresolved?: boolean } = {}): Promise<Incident[]> {
    return listIncidents(this.#pool, query);
  }

  get(id: string): Promise<IncidentDetail> {
    return getIncident(this.#pool, id);
  }

  async open(command: OpenIncidentCommand): Promise<IncidentDetail> {
    const title = requireText(command.title, 'A title', MAX_TITLE);
    const summary = redactSensitiveText(command.summary?.trim() ?? '');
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
    if (incident.status === 'resolved' || incident.status === 'reviewed') throw new ConflictError('This incident is resolved already');
    if (release && incident.switch) {
      const flipped = incident.switch;
      if (flipped.kind === 'agent') await idempotent(() => this.#switches.resumeAgent(flipped.agentId, by));
      if (flipped.kind === 'pipeline') await idempotent(() => this.#switches.resumePipeline(by));
      if (flipped.kind === 'halt') await idempotent(() => this.#switches.resume(by));
    }
    await resolveIncident(this.#pool, id, text, by);
    return this.get(id);
  }

  /**
   * A postmortem to start from: the incident's summary, the resolution as the first follow-up, and
   * a timeline drafted from the audit log. People rewrite it before they save it.
   */
  async postmortemDraft(id: string): Promise<PostmortemText> {
    const incident = await this.get(id);
    const trail = await incidentAuditTrail(this.#pool, id);
    return {
      summary: incident.summary,
      impact: '',
      timeline: trail.map(timelineLine).join('\n'),
      cause: incident.notes.map((note) => note.text).join('\n\n'),
      helped: '',
      hurt: '',
      followUps: incident.resolved?.resolution ?? '',
    };
  }

  /** Writes the postmortem of a resolved incident, which makes it reviewed. Summary and cause are required. */
  async writePostmortem(id: string, text: PostmortemText, by: Actor): Promise<IncidentDetail> {
    const cleaned = Object.fromEntries(
      POSTMORTEM_SECTIONS.map(({ key, title }) => {
        const value = (text[key] ?? '').trim();
        if (value.length > MAX_TEXT) throw new ValidationError(`${title} has at most ${MAX_TEXT} characters`);
        return [key, redactSensitiveText(value)];
      }),
    ) as PostmortemText;
    requireText(cleaned.summary, 'A summary', MAX_TEXT);
    requireText(cleaned.cause, 'The cause', MAX_TEXT);
    await writePostmortem(this.#pool, id, cleaned, by);
    return this.get(id);
  }

  /** The postmortem as Markdown; a ValidationError if none is written yet. */
  async postmortemMarkdown(id: string): Promise<{ reference: string; markdown: string }> {
    const incident = await this.get(id);
    const reference = incidentReference(incident.number);
    if (!incident.postmortem) throw new ValidationError(`${reference} has no postmortem yet`);
    return { reference, markdown: redactSensitiveText(postmortemMarkdown(reference, incident, incident.postmortem)) };
  }

  /**
   * Proposes a policy change as a follow-up of the incident (ADR 0019). It is linked to the
   * incident, so the incident page shows it and what came of it.
   */
  async proposePolicyChange(id: string, change: { source: string; summary: string; replaces?: number }, by: Actor): Promise<Action> {
    const incident = await this.get(id);
    const action = await this.#policyChanges.propose({
      source: change.source,
      replaces: change.replaces,
      summary: `${change.summary.trim()} (follow-up of ${incidentReference(incident.number)})`,
      by,
    });
    await linkToIncident(this.#pool, id, { type: 'action', id: action.id }, by);
    return action;
  }
}
