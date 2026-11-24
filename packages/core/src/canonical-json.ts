export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject {
  [key: string]: JsonValue;
}

/**
 * Serializes a JSON value deterministically: object keys sorted, no whitespace.
 * The same value always yields the same string, so it can be hashed.
 * Throws on anything that is not plain JSON (undefined, functions, Dates, NaN, …)
 * instead of silently dropping or converting it.
 */
export function canonicalize(value: unknown): string {
  return serialize(value, '$');
}

function serialize(value: unknown, path: string): string {
  if (value === null) return 'null';
  switch (typeof value) {
    case 'boolean':
      return value ? 'true' : 'false';
    case 'number':
      if (!Number.isFinite(value)) throw new TypeError(`${path}: ${value} is not valid JSON`);
      return JSON.stringify(value);
    case 'string':
      return JSON.stringify(value);
    case 'object': {
      if (Array.isArray(value)) {
        return `[${value.map((item, i) => serialize(item, `${path}[${i}]`)).join(',')}]`;
      }
      const proto: unknown = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        throw new TypeError(`${path}: only plain objects are allowed`);
      }
      const record = value as Record<string, unknown>;
      const members = Object.keys(record)
        .sort()
        .map((key) => {
          const member = record[key];
          if (member === undefined) throw new TypeError(`${path}.${key}: undefined is not valid JSON`);
          return `${JSON.stringify(key)}:${serialize(member, `${path}.${key}`)}`;
        });
      return `{${members.join(',')}}`;
    }
    default:
      throw new TypeError(`${path}: ${typeof value} is not valid JSON`);
  }
}
