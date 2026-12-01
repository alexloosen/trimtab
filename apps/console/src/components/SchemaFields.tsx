import type { JsonObject, JsonValue } from '@trimtab/core';

type Schema = { [key: string]: JsonValue };

function isSchema(value: JsonValue | undefined): value is Schema {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** "string", "string or null", "one of feature, bug", "list of string". */
function typeOf(schema: Schema): string {
  if (Array.isArray(schema.enum)) return `one of ${schema.enum.map((value) => JSON.stringify(value)).join(', ')}`;
  if (schema.const !== undefined) return `exactly ${JSON.stringify(schema.const)}`;
  const types = Array.isArray(schema.type) ? schema.type.map(String) : typeof schema.type === 'string' ? [schema.type] : [];
  const items = isSchema(schema.items) ? typeOf(schema.items) : null;
  const named = types.map((type) => (type === 'array' && items ? `list of ${items}` : type));
  return named.length > 0 ? named.join(' or ') : 'any value';
}

/** Limits a person should know about, in plain words. */
function limitsOf(schema: Schema): string[] {
  const limits: string[] = [];
  if (typeof schema.minLength === 'number' && schema.minLength > 0) limits.push(`at least ${schema.minLength} characters`);
  if (typeof schema.maxLength === 'number') limits.push(`at most ${schema.maxLength} characters`);
  if (typeof schema.minimum === 'number') limits.push(`at least ${schema.minimum}`);
  if (typeof schema.maximum === 'number') limits.push(`at most ${schema.maximum}`);
  if (typeof schema.maxItems === 'number') limits.push(`at most ${schema.maxItems} items`);
  if (typeof schema.pattern === 'string') limits.push(`matches ${schema.pattern}`);
  if (typeof schema.format === 'string') limits.push(schema.format);
  return limits;
}

function Fields({ schema }: { schema: Schema }) {
  const properties = isSchema(schema.properties) ? Object.entries(schema.properties) : [];
  const required = new Set(Array.isArray(schema.required) ? schema.required.map(String) : []);
  if (properties.length === 0) return <p className="muted small">No fields.</p>;
  return (
    <ul className="schema-fields">
      {properties.map(([name, raw]) => {
        const field = isSchema(raw) ? raw : {};
        const limits = limitsOf(field);
        return (
          <li key={name}>
            <code>{name}</code> <span className="muted">{typeOf(field)}</span>
            {required.has(name) ? <span className="badge">required</span> : <span className="muted small"> optional</span>}
            {typeof field.description === 'string' && <span className="small"> — {field.description}</span>}
            {limits.length > 0 && <span className="muted small"> ({limits.join(', ')})</span>}
            {isSchema(field.properties) && <Fields schema={field} />}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * An action type's target or payload schema as a list of fields, for people. Agents get the schema
 * itself; anything this doesn't put in words is in the raw schema below it.
 */
export function SchemaFields({ schema }: { schema: JsonObject }) {
  return <Fields schema={schema} />;
}
