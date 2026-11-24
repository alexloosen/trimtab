/**
 * Domain errors. Every layer throws these; the adapters map them to their protocol
 * (HTTP status, MCP error, CLI exit code) in one place each.
 */

export class NotFoundError extends Error {
  constructor(what: string, id: string) {
    super(`${what} ${id} not found`);
    this.name = 'NotFoundError';
  }
}

/** Input that is well-formed but not acceptable, e.g. an invalid identifier. */
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

/** The request conflicts with the current state, e.g. deciding an action that is no longer queued. */
export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConflictError';
  }
}

/** Credentials are missing or don't identify anyone. */
export class AuthenticationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuthenticationError';
  }
}

/** The caller is known but not allowed to do this, e.g. a paused agent. */
export class PermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PermissionError';
  }
}
