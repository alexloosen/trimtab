import { EXECUTOR, type Action } from '@trimtab/core';
import { POLICY_CHANGE, type Connector, type ConnectorResult } from '@trimtab/connectors';
import type { PolicyService } from './policy-service.ts';

/**
 * Carries out approved policy changes (ADR 0019) by activating the new version. It is Trimtab's own
 * connector: the system it changes is Trimtab, so it lives with the services instead of in
 * packages/connectors, and nothing simulates it.
 */
export class PolicyConnector implements Connector {
  readonly id = 'policy';
  readonly actionTypes = [POLICY_CHANGE];
  readonly #versions: PolicyService;

  constructor(versions: PolicyService) {
    this.#versions = versions;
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
}
