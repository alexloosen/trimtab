import type { ConnectorCatalog, ConnectorDescription, JsonSchema } from '@trimtab/connectors';
import { NotFoundError, ValidationError, type RiskTier } from '@trimtab/core';
import { evaluate, isGranted, type Decision } from '@trimtab/policy';
import type { ActionService } from './action-service.ts';
import type { PolicySource } from './policy-source.ts';

/**
 * One part of what a tenant works with besides its connectors, e.g. inbound mail or agent runs,
 * as its configuration set it up (ADR 0023).
 */
export interface SetupArea {
  name: string;
  state: 'on' | 'off';
  /** One line on what it does now, or why it is off. */
  detail: string;
  /** The settings that change it, by their environment names. */
  settings: string[];
}

/** An action type as people see it on the connectors page: its contract, where it goes, and what the policy does with it. */
export interface ConnectorActionType {
  type: string;
  description: string;
  readOnly: boolean;
  /** How Trimtab undoes it, if it can. */
  undo: { how: string; restores: boolean } | null;
  /** Where it goes in the connected system, e.g. an n8n webhook path. */
  route: string | null;
  target: JsonSchema;
  payload: JsonSchema;
  /** What the active policy does with it in general; rules for some agents or targets may differ. */
  policy: { tier: RiskTier; decision: Decision; reason: string; rule: string };
  /** The agents the policy lets propose it; null if the policy grants every type to every agent. */
  grantedTo: string[] | null;
}

export interface ConnectorOverview extends ConnectorDescription {
  id: string;
  /** Whether an admin can test the connection from the console. */
  checkable: boolean;
  types: ConnectorActionType[];
}

export interface ConnectionCheck {
  ok: boolean;
  /** What the check found, or why it failed. */
  detail: string;
  checkedAt: string;
}

/** An error's message, with its cause: fetch only says "fetch failed" and keeps the reason (refused, unknown host) there. */
function reasonOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message;
}

/**
 * What a tenant is connected to and how it is set up, for the console's setup page: which
 * connectors carry out which action types, and what the rest of its configuration switched on.
 * Reads only; the configuration itself lives in the environment and the tenant's file.
 */
export class SetupService {
  readonly #catalog: ConnectorCatalog;
  readonly #actions: ActionService;
  readonly #policy: PolicySource;
  readonly #areas: readonly SetupArea[];

  constructor(catalog: ConnectorCatalog, actions: ActionService, policy: PolicySource, areas: readonly SetupArea[]) {
    this.#catalog = catalog;
    this.#actions = actions;
    this.#policy = policy;
    this.#areas = areas;
  }

  areas(): readonly SetupArea[] {
    return this.#areas;
  }

  /** Every connector that carries out at least one action type, with those types. */
  async connectors(): Promise<ConnectorOverview[]> {
    const policy = await this.#policy.current();
    return this.#catalog
      .connectors()
      .filter(({ types }) => types.length > 0)
      .map(({ connector, types }) => {
        const description = connector.describe();
        return {
          id: connector.id,
          ...description,
          checkable: connector.check !== undefined,
          types: types.map(({ spec, undo }) => {
            const rating = evaluate(policy, { type: spec.type, reversible: this.#actions.reversible(spec.type) });
            return {
              type: spec.type,
              description: spec.description,
              readOnly: spec.readOnly === true,
              undo: undo ? { how: undo.how, restores: undo.restores } : null,
              route: description.routes?.[spec.type] ?? null,
              target: spec.target,
              payload: spec.payload,
              policy: { tier: rating.tier, decision: rating.decision, reason: rating.reason, rule: rating.rule },
              grantedTo: policy.agents ? Object.keys(policy.agents).filter((agentId) => isGranted(policy, agentId, spec.type)) : null,
            };
          }),
        };
      });
  }

  /** Tests a connector's connection without carrying anything out. A failed connection is a result, not an error. */
  async check(connectorId: string): Promise<ConnectionCheck> {
    const found = this.#catalog.connectors().find(({ connector }) => connector.id === connectorId);
    if (!found) throw new NotFoundError('Connector', connectorId);
    const { check } = found.connector;
    if (!check) throw new ValidationError(`${found.connector.describe().name} has nothing to connect to`);
    const checkedAt = () => new Date().toISOString();
    try {
      return { ok: true, detail: await check.call(found.connector), checkedAt: checkedAt() };
    } catch (error) {
      return { ok: false, detail: reasonOf(error), checkedAt: checkedAt() };
    }
  }
}
