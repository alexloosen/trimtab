import { readFile } from 'node:fs/promises';
import { isActionType } from '@trimtab/core';
import type { JsonSchema, N8nActionType, N8nSettings } from '@trimtab/connectors';
import { parse } from 'yaml';

const REFERENCE = /^\$\{([A-Z_][A-Z0-9_]*)\}$/;
const TYPE_FIELDS = ['type', 'description', 'target', 'payload', 'webhook', 'undo'];

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} must be a mapping`);
  return value as Record<string, unknown>;
}

function text(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where} must be a non-empty string`);
  return value;
}

/** An object schema for a target or payload; anything else would let any value through. */
function objectSchema(value: unknown, where: string): JsonSchema {
  const schema = record(value, where);
  if (schema.type !== 'object') throw new Error(`${where} must be a JSON schema of type object`);
  return schema;
}

/**
 * The action types a tenant's n8n workflows carry out, and how to reach them (ADR 0024), from the
 * file `TRIMTAB_N8N_FILE` names. The shared secret is a `${VARIABLE}` reference, read from `env`.
 */
export async function loadN8nSettings(file: string, env: NodeJS.ProcessEnv): Promise<N8nSettings> {
  const doc = record(parse(await readFile(file, 'utf8')) ?? {}, file);
  for (const key of Object.keys(doc)) if (!['baseUrl', 'secret', 'types', 'timeoutSeconds'].includes(key)) throw new Error(`${file}: ${key} is not a known field`);
  const reference = REFERENCE.exec(text(doc.secret, `${file}: secret`));
  if (!reference) throw new Error(`${file}: secret is a secret; write it as \${VARIABLE} and set that variable instead`);
  const secret = env[reference[1]!];
  if (!secret) throw new Error(`${file}: secret refers to ${reference[1]}, which is not set`);
  if (!Array.isArray(doc.types) || doc.types.length === 0) throw new Error(`${file}: types must list at least one action type`);
  const types = doc.types.map((raw, i): N8nActionType => {
    const where = `${file}: types[${i}]`;
    const spec = record(raw, where);
    for (const key of Object.keys(spec)) if (!TYPE_FIELDS.includes(key)) throw new Error(`${where}.${key} is not a known field`);
    const type = text(spec.type, `${where}.type`);
    if (!isActionType(type)) throw new Error(`${where}.type "${type}" is not an action type like ticket.move`);
    return {
      type,
      description: text(spec.description, `${where}.description`),
      target: objectSchema(spec.target, `${where}.target`),
      payload: objectSchema(spec.payload, `${where}.payload`),
      webhook: text(spec.webhook, `${where}.webhook`),
      ...(spec.undo === undefined ? {} : { undo: text(spec.undo, `${where}.undo`) }),
    };
  });
  const duplicate = types.find((spec, i) => types.findIndex((other) => other.type === spec.type) !== i);
  if (duplicate) throw new Error(`${file}: ${duplicate.type} is listed twice`);
  const timeoutSeconds = doc.timeoutSeconds === undefined ? 30 : Number(doc.timeoutSeconds);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) throw new Error(`${file}: timeoutSeconds must be a positive number`);
  return { baseUrl: text(doc.baseUrl, `${file}: baseUrl`), secret, types, timeoutMs: timeoutSeconds * 1000 };
}
