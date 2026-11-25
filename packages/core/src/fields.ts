import type { JsonObject, JsonValue } from './canonical-json.ts';

/** One field of an action's target or payload, as a person reads it. */
export interface Field {
  name: string;
  text: string;
  /** Long or multi-line text, or structured data: shown as a block of its own, not after the name. */
  block: boolean;
}

/** Above this length a single line reads better as a block than after its field name. */
const INLINE_LIMIT = 100;

function isScalar(value: JsonValue): value is null | boolean | number | string {
  return value === null || typeof value !== 'object';
}

function fieldOf(name: string, value: JsonValue): Field {
  if (typeof value === 'string') return { name, text: value, block: value.includes('\n') || value.length > INLINE_LIMIT };
  if (isScalar(value)) return { name, text: String(value), block: false };
  if (Array.isArray(value) && value.every(isScalar)) {
    const text = value.length === 0 ? '(none)' : value.map(String).join(', ');
    return { name, text, block: text.length > INLINE_LIMIT };
  }
  return { name, text: JSON.stringify(value, null, 2), block: true };
}

/**
 * An action's target or payload as fields, in the order they are stored: text as written, not as JSON with
 * escaped line breaks. Action types a tenant declares itself (ADR 0024) carry e.g. a ticket comment
 * in Markdown, which an approver must be able to read before deciding.
 */
export function fieldsOf(value: JsonObject): Field[] {
  return Object.entries(value).map(([name, item]) => fieldOf(name, item));
}

/** The same as plain text, e.g. for a notification mail: one field per line, blocks indented below. */
export function fieldsAsText(value: JsonObject): string {
  return fieldsOf(value)
    .map((field) =>
      field.block
        ? `${field.name}:\n${field.text
            .split('\n')
            .map((line) => `    ${line}`.trimEnd())
            .join('\n')}`
        : `${field.name}: ${field.text}`,
    )
    .join('\n');
}
