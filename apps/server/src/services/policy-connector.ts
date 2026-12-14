import { EXECUTOR, type Action } from '@trimtab/core';
import { POLICY_CHANGE, type Connector, type ConnectorDescription, type ConnectorResult, type UndoMethod } from '@trimtab/connectors';
import type { PolicyService } from './policy-service.ts';

/**
 * Carries out approved policy changes (ADR 0019) by activating the new version. It is Trimtab's own
 * connector: the system it changes is Trimtab, so it lives with the services instead of in
 * packages/connectors, and nothing simulates it.
 */
export class PolicyConnector implements Connector {
  readonly id = 'policy';
  readonly actionTypes = [POLICY_CHANGE];
  readonly undo: readonly UndoMethod[] = [{ type: POLICY_CHANGE.type, how: 'Activates the version it replaced again, as a new version', restores: true }];
  readonly #versions: PolicyService;

  constructor(versions: PolicyService) {
    this.#versions = versions;
  }

  describe(): ConnectorDescription {
    return { name: 'Trimtab policy', real: true, details: [{ label: 'Effect', value: 'Activates a new policy version once it is approved' }] };
  }

  async reconcile(action: Action): Promise<ConnectorResult | null> {
    const version = (await this.#versions.history()).find(item => item.change?.actionId === action.id);
    if (!version) return null;
    return { summary: `Activated ${version.version} as policy version ${version.seq}`, seq: version.seq, version: version.version };
  }

  async execute(action: Action): Promise<ConnectorResult> {
    const { source, replaces, summary } = action.payload;
    if (typeof source !== 'string' || typeof replaces !== 'number' || typeof summary !== 'string') {
      // The catalog checked the payload at proposal; this only satisfies the types.
      throw new Error('A policy.change needs source, replaces and summary');
    }
    // Fails if another version was activated since the proposal: the approvers saw a diff against
    // the version it replaces, not against whatever is active now.
    const version = await this.#versions.activate({ source, replaces, reason: summary, by: EXECUTOR, actionId: action.id });
    return { summary: `Activated ${version.version} as policy version ${version.seq}`, seq: version.seq, version: version.version };
  }

  /**
   * Undoes a policy change (ADR 0027): the version it replaced becomes active again, as a new
   * version, so the history keeps both. Fails if yet another version was activated since: undoing
   * would then also drop that one, which nobody approved.
   */
  async compensate(original: Action, _context: unknown, undo: Action): Promise<ConnectorResult> {
    const activated = original.execution?.result?.seq;
    const replaced = original.payload.replaces;
    if (typeof activated !== 'number' || typeof replaced !== 'number') throw new Error('The policy change recorded no version, so there is nothing to undo');
    const previous = await this.#versions.get(replaced);
    const version = await this.#versions.activate({
      source: previous.source,
      replaces: activated,
      reason: `Undoes policy version ${activated}: ${undo.reason}`,
      by: EXECUTOR,
      actionId: undo.id,
    });
    return { summary: `Activated ${version.version} (as version ${replaced} was) again as policy version ${version.seq}`, seq: version.seq, version: version.version };
  }
}
