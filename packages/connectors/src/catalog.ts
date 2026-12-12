import { undoTypeOf, ValidationError, type JsonObject } from '@trimtab/core';
import AjvModule, { type ErrorObject, type ValidateFunction } from 'ajv';
import { undoSpec } from './action-types.ts';
import type { ActionTypeSpec, Connector, UndoMethod } from './connector.ts';

// Ajv is CommonJS; under Node's ESM interop its class is the default export's `default`.
const Ajv = AjvModule.default;

interface Entry {
  spec: ActionTypeSpec;
  simulated: boolean;
  connector: Connector;
  /** How the connector undoes it, for types it can undo. */
  undo: UndoMethod | null;
  /** Whether it is the `<type>.undo` the catalog offers for a type its connector can undo. */
  isUndo: boolean;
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
      const simulated = !connector.describe().real;
      const methods = (connector.undo ?? []).filter((method) => connector.actionTypes.some((spec) => spec.type === method.type));
      const offered = [
        ...connector.actionTypes.map((spec) => ({ spec, undo: methods.find((method) => method.type === spec.type) ?? null, isUndo: false })),
        ...methods.map((method) => ({ spec: undoSpec(method), undo: null, isUndo: true })),
      ];
      for (const { spec, undo, isUndo } of offered) {
        const existing = this.#entries.get(spec.type);
        if (existing) throw new Error(`Action type ${spec.type} is offered by both ${existing.connector.id} and ${connector.id}`);
        this.#entries.set(spec.type, {
          spec,
          simulated,
          connector,
          undo,
          isUndo,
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

  /**
   * Every connector with the action types it carries out, in the order they were given (the
   * simulated outbox last in the default catalog). Undo types appear as their type's `undo`.
   */
  connectors(): { connector: Connector; types: { spec: ActionTypeSpec; undo: UndoMethod | null }[] }[] {
    return this.#connectors.map((connector) => ({
      connector,
      types: [...this.#entries.values()]
        .filter((entry) => entry.connector === connector && !entry.isUndo)
        .map(({ spec, undo }) => ({ spec, undo }))
        .sort((a, b) => a.spec.type.localeCompare(b.spec.type)),
    }));
  }


  /** All action types, sorted by name. */
  specs(): ActionTypeSpec[] {
    return [...this.#entries.values()].map((entry) => entry.spec).sort((a, b) => a.type.localeCompare(b.type));
  }

  /** Whether Trimtab can undo actions of this type once they are carried out (ADR 0017). */
  canUndo(type: string): boolean {
    return this.#entries.has(undoTypeOf(type));
  }

  /** How actions of this type are undone; null if they can't be (or are reads, see isReadOnly). */
  undoMethod(type: string): UndoMethod | null {
    return this.#entries.get(type)?.undo ?? null;
  }

  /** Whether undoing this type puts things back as they were, for the policy's rule that T1 means reversible. */
  restores(type: string): boolean {
    return this.undoMethod(type)?.restores === true;
  }

  /** Whether the type only reads, so there is nothing to undo. */
  isReadOnly(type: string): boolean {
    return this.#entries.get(type)?.spec.readOnly === true;
  }

  simulated(type: string): boolean {
    const entry = this.#entries.get(type);
    if (!entry) throw new ValidationError(`Unknown action type ${type}`);
    return entry.simulated;
  }

  connectorFor(type: string): Connector {
    const entry = this.#entries.get(type);
    if (!entry) throw new ValidationError(`No connector handles action type ${type}`);
    return entry.connector;
  }

  /** Permission checks only have a target. Use the same compiled validator as a proposal. */
  validateTarget(type: string, target: JsonObject): void {
    const entry = this.#entries.get(type);
    if (!entry) throw new ValidationError(`Unknown action type ${type}`);
    if (!entry.validateTarget(target)) {
      throw new ValidationError(`Invalid ${type}: ${describeErrors('target', entry.validateTarget.errors)}`);
    }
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
