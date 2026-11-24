import type { Action, JsonObject } from '@trimtab/core';

/** A JSON Schema (draft 2020-12 subset that Ajv understands) for an action's target or payload. */
export type JsonSchema = Record<string, unknown>;

/** One kind of action a connector can carry out, with the contract an agent must follow. */
export interface ActionTypeSpec {
  /** Dotted name, e.g. `mail.send`. */
  type: string;
  /** Plain-language description, shown to people and offered to agents as the tool description. */
  description: string;
  target: JsonSchema;
  payload: JsonSchema;
}

/** What a connector may use while executing; provided by the executor. */
export interface ExecutionContext {
  /**
   * Records an effect in the outbox, where people can see what was done. Idempotent per action:
   * recording again for the same action (e.g. after a crash and retry) keeps the first entry.
   */
  recordInOutbox(summary: string): Promise<void>;
}

/**
 * Carries out actions of the types it declares against one system. Connectors are strategies:
 * the executor doesn't know which system it talks to. `execute` must be idempotent per action id,
 * because execution is at-least-once (see ADR 0006).
 */
export interface Connector {
  id: string;
  actionTypes: readonly ActionTypeSpec[];
  /** Returns a JSON result that is stored with the action and shown in the audit log. Throws on failure. */
  execute(action: Action, context: ExecutionContext): Promise<JsonObject>;
}
