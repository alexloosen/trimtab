import { undoTypeOf, ValidationError, type JsonObject } from '@trimtab/core';
import AjvModule, { type ErrorObject, type ValidateFunction } from 'ajv';
import { undoSpec } from './action-types.ts';
import type { ActionTypeSpec, Connector } from './connector.ts';

// Ajv is CommonJS; under Node's ESM interop its class is the default export's `default`.
const Ajv = AjvModule.default;

interface Entry {
  spec: ActionTypeSpec;
  connector: Connector;
  validateTarget: ValidateFunction;
  validatePayload: ValidateFunction;
}

function describeErrors(part: 'target' | 'payload', errors: ErrorObject[] | null | undefined): string {
  return (errors ?? [])
    .map((error) => {
      const path = `${part}${error.instancePath.replaceAll('/', '.')}`;
      if (error.keyword === 'additionalProperties') return `${path} has an unknown field "${String(error.params.additionalProperty)}"`;
      return `${path} ${error.message ?? 'is invalid'}`;
    })
    .join('; ');
}

/**
 * The action types Trimtab can carry out, and which connector carries out each. Proposals are
 * checked against it before the policy sees them: an agent can only ask for what exists, in the
 * shape the connector expects.
 */
export class ConnectorCatalog {
  readonly #entries = new Map<string, Entry>();
  readonly #connectors: readonly Connector[];

  constructor(connectors: readonly Connector[]) {
    this.#connectors = connectors;
    const ajv = new Ajv({ allErrors: true, strict: true });
    for (const connector of connectors) {
      const undoable = (connector.undoableTypes ?? []).filter((type) => connector.actionTypes.some((spec) => spec.type === type));
      for (const spec of [...connector.actionTypes, ...undoable.map(undoSpec)]) {
        const existing = this.#entries.get(spec.type);
        if (existing) throw new Error(`Action type ${spec.type} is offered by both ${existing.connector.id} and ${connector.id}`);
        this.#entries.set(spec.type, {
          spec,
          connector,
          validateTarget: ajv.compile(spec.target),
          validatePayload: ajv.compile(spec.payload),
        });
      }
    }
  }

  /** This catalog with more connectors, e.g. Trimtab's own for policy changes. */
  with(...connectors: Connector[]): ConnectorCatalog {
    return new ConnectorCatalog([...this.#connectors, ...connectors]);
  }

  /** All action types, sorted by name. */
  specs(): ActionTypeSpec[] {
    return [...this.#entries.values()].map((entry) => entry.spec).sort((a, b) => a.type.localeCompare(b.type));
  }

  /** Whether Trimtab can undo actions of this type once they are carried out (ADR 0017). */
  canUndo(type: string): boolean {
    return this.#entries.has(undoTypeOf(type));
  }

  connectorFor(type: string): Connector {
    const entry = this.#entries.get(type);
    if (!entry) throw new ValidationError(`No connector handles action type ${type}`);
    return entry.connector;
  }

  /** Throws ValidationError naming every problem, so an agent can correct its proposal in one go. */
  validate(proposal: { type: string; target: JsonObject; payload: JsonObject }): void {
    const entry = this.#entries.get(proposal.type);
    if (!entry) {
      throw new ValidationError(`Unknown action type ${proposal.type}. Known types: ${[...this.#entries.keys()].sort().join(', ')}`);
    }
    const problems: string[] = [];
    if (!entry.validateTarget(proposal.target)) problems.push(describeErrors('target', entry.validateTarget.errors));
    if (!entry.validatePayload(proposal.payload)) problems.push(describeErrors('payload', entry.validatePayload.errors));
    if (problems.length > 0) throw new ValidationError(`Invalid ${proposal.type}: ${problems.join('; ')}`);
  }
}
