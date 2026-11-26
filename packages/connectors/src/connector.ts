import type { Action, JsonObject, Message } from '@trimtab/core';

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
  /** A read: it changes nothing, so there is nothing to undo (ADR 0027). */
  readOnly?: boolean;
}

/** How a connector undoes one of its action types (ADRs 0017, 0027). */
export interface UndoMethod {
  type: string;
  /** What undoing does, shown before a person asks for it, e.g. "Deletes the comment". */
  how: string;
  /**
   * Whether undoing puts things back as they were. False for a counter-action that leaves a trace,
   * such as a retraction mail or a revert commit: the policy counts those types as irreversible.
   */
  restores: boolean;
  /** What a person may add when undoing, e.g. the text of a retraction; nothing if absent. */
  payload?: JsonSchema;
}

/** A mail a connector sent, to be filed into the case's conversation. */
export interface SentMessage {
  /** Without angle brackets. */
  messageId: string;
  inReplyTo: string | null;
  references: string[];
  from: { address: string; name: string | null };
  to: string[];
  subject: string;
  text: string;
  sentAt: Date;
}

/** What a connector may use while executing; provided by the executor. Connectors never see the database. */
export interface ExecutionContext {
  /** The case the action belongs to. */
  case: {
    id: string;
    /** `TT-42`, for mail subjects. */
    reference: string;
    /** The case's conversation, oldest first. */
    messages(): Promise<Message[]>;
  };
  /**
   * Records a simulated effect in the outbox. Idempotent per action: recording again for the same
   * action (e.g. after a crash and retry) keeps the first entry.
   */
  recordInOutbox(summary: string): Promise<void>;
  /** Files a sent mail into the case's conversation. Idempotent per Message-ID. */
  recordSentMessage(message: SentMessage): Promise<void>;
  /** Tracks a pull request the action opened, so its reviews and merge reach the case. Idempotent per repo and number. */
  recordPullRequest(pullRequest: OpenedPullRequest): Promise<void>;
}

/** A pull request a connector opened (or found already open), to be tracked with the case. */
export interface OpenedPullRequest {
  repo: string;
  number: number;
  url: string;
  head: string;
  base: string;
  /** Whether it was opened as a draft, if the connector knows; only used to tell people. */
  draft?: boolean;
}

/**
 * Carries out actions of the types it declares against one system. Connectors are strategies:
 * the executor doesn't know which system it talks to. `execute` must be idempotent per action id
 * where the target system allows it, because execution is at-least-once (see ADR 0006).
 */
export interface Connector {
  id: string;
  actionTypes: readonly ActionTypeSpec[];
  /**
   * Returns a JSON result that is stored with the action and shown in the audit log. It always has
   * `summary`, one line saying what happened. Throws on failure.
   */
  execute(action: Action, context: ExecutionContext): Promise<ConnectorResult>;
  /** How it undoes its types (ADRs 0017, 0027); the catalog offers a `<type>.undo` type for each. */
  undo?: readonly UndoMethod[];
  /**
   * Undoes an action it carried out, from what its execution recorded (`original.execution.result`).
   * `undo` is the undo action, with what the person added. Throws, with the reason, if it can't
   * (e.g. a branch moved on since); must be idempotent per undo action, like execute.
   */
  compensate?(original: Action, context: ExecutionContext, undo: Action): Promise<ConnectorResult>;
}

export interface ConnectorResult extends JsonObject {
  summary: string;
}
