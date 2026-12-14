import { ConflictError, redactSensitiveText, TRIMTAB_AGENT_ID, ValidationError, type Action, type Actor } from '@trimtab/core';
import { POLICY_CHANGE_TYPE } from '@trimtab/policy';
import type { ActionService } from './action-service.ts';
import type { AgentService } from './agent-service.ts';
import type { CaseService } from './case-service.ts';
import { checkedPolicy, type PolicyService } from './policy-service.ts';

export interface ProposePolicyChangeCommand {
  /** The complete new policy, as YAML. */
  source: string;
  /** Version compared by the editor. Older API clients propose against the current version. */
  replaces?: number;
  /** What changes and why, in a sentence or two; the reason approvers read. */
  summary: string;
  /** Who asks for it; they can't approve it themselves (four eyes, ADR 0019). */
  by: Actor;
  /** The case it belongs to, e.g. an incident's; a case of its own if omitted. */
  caseId?: string;
  /** Set by the trust ramp (ADR 0020): whose track record the change rests on. */
  trustRamp?: { agent: string; type: string; evidence: string[] };
}

/**
 * Changing the policy (ADR 0019). A change is an action, `policy.change`, which Trimtab's own agent
 * proposes for the person who asks. The policy rates it T3, so it waits for a second person; once
 * approved, the executor activates the new version through the policy connector.
 */
export class PolicyChangeService {
  readonly #actions: ActionService;
  readonly #agents: AgentService;
  readonly #cases: CaseService;
  readonly #versions: PolicyService;

  constructor(actions: ActionService, agents: AgentService, cases: CaseService, versions: PolicyService) {
    this.#actions = actions;
    this.#agents = agents;
    this.#cases = cases;
    this.#versions = versions;
  }

  /**
   * Proposes replacing the active policy with `source`. Refused (ValidationError) if the source is
   * invalid, would lower the bar for changing the policy, or changes nothing.
   */
  async propose(command: ProposePolicyChangeCommand): Promise<Action> {
    const summary = redactSensitiveText(command.summary.trim());
    if (!summary) throw new ValidationError('Say what changes and why');
    const proposed = checkedPolicy(command.source);
    const active = await this.#versions.active();
    if (!active) throw new ValidationError('No policy is active yet, so there is nothing to change');
    if (command.replaces !== undefined && command.replaces !== active.seq) {
      throw new ConflictError('The active policy changed. Compare the draft with the new version before proposing.');
    }
    if (proposed.version === active.version) throw new ValidationError('The proposed policy is the active one; it changes nothing');
    await this.#agents.ensureTrimtab();
    const caseId = command.caseId ?? (await this.#cases.open({ title: `Policy change: ${firstLine(summary)}`, source: 'policy', openedBy: command.by })).case.id;
    return this.#actions.propose({
      caseId,
      agentId: TRIMTAB_AGENT_ID,
      type: POLICY_CHANGE_TYPE,
      target: { policy: active.policyId },
      payload: { source: command.source, replaces: active.seq, summary, ...(command.trustRamp ? { trustRamp: command.trustRamp } : {}) },
      reason: summary,
      requestedBy: command.by,
    });
  }
}

/** A case title from a summary: its first line, cut at a readable length. */
function firstLine(text: string): string {
  const line = text.split('\n')[0] ?? text;
  return line.length > 120 ? `${line.slice(0, 117)}…` : line;
}
