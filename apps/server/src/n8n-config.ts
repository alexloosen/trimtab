import { readFile } from 'node:fs/promises';
import { isActionType } from '@trimtab/core';
import type { JsonSchema, N8nActionType, N8nSettings } from '@trimtab/connectors';
import { parse } from 'yaml';

const REFERENCE = /^\$\{([A-Z_][A-Z0-9_]*)\}$/;
const TYPE_FIELDS = ['type', 'description', 'target', 'payload', 'webhook', 'undo', 'undoHow', 'undoRestores', 'readOnly'];

/** A secret from the environment, named in the file as `${VARIABLE}`; never the value itself. */
function secretFrom(file: string, field: string, value: unknown, env: NodeJS.ProcessEnv): string {
  const reference = REFERENCE.exec(text(value, `${file}: ${field}`));
  if (!reference) throw new Error(`${file}: ${field} is a secret; write it as \${VARIABLE} and set that variable instead`);
  const resolved = env[reference[1]!];
  if (!resolved) throw new Error(`${file}: ${field} refers to ${reference[1]}, which is not set`);
  return resolved;
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error(`${where} must be a mapping`);
  return value as Record<string, unknown>;
}

function flag(value: unknown, where: string): boolean | undefined {
  if (value !== undefined && typeof value !== 'boolean') throw new Error(`${where} must be true or false`);
  return value;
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

/** Direct secrets set in the console (`TRIMTAB_N8N_SECRET`, `TRIMTAB_N8N_TOKEN`) so the UI needs no `${VAR}` indirection. */
export interface DirectN8nSecrets {
  secret?: string | null;
  token?: string | null;
}

/**
 * The action types a tenant's n8n workflows carry out, and how to reach them (ADR 0024), from the
 * file `TRIMTAB_N8N_FILE` names. The shared secret is a `${VARIABLE}` reference, read from `env`,
 * or supplied directly via encrypted console settings.
 */
export async function loadN8nSettings(file: string, env: NodeJS.ProcessEnv, direct?: DirectN8nSecrets): Promise<N8nSettings> {
  return parseN8nSettings(await readFile(file, 'utf8'), file, env, direct);
}

/** The same from text, e.g. as set in the console (ADR 0031); `file` names where it came from in errors. */
export function parseN8nSettings(source: string, file: string, env: NodeJS.ProcessEnv, direct?: DirectN8nSecrets): N8nSettings {
  const doc = record(parse(source) ?? {}, file);
  for (const key of Object.keys(doc)) if (!['baseUrl', 'secret', 'token', 'types', 'timeoutSeconds'].includes(key)) throw new Error(`${file}: ${key} is not a known field`);
  const secret =
    direct?.secret
      ? direct.secret
      : doc.secret !== undefined
        ? secretFrom(file, 'secret', doc.secret, env)
        : (() => {
            throw new Error(`${file}: secret is required (set the shared webhook secret or write secret: \${VARIABLE})`);
          })();
  const token = direct?.token ? direct.token : doc.token === undefined ? undefined : secretFrom(file, 'token', doc.token, env);
  if (!Array.isArray(doc.types) || doc.types.length === 0) throw new Error(`${file}: types must list at least one action type`);
  const types = doc.types.map((raw, i): N8nActionType => {
    const where = `${file}: types[${i}]`;
    const spec = record(raw, where);
    for (const key of Object.keys(spec)) if (!TYPE_FIELDS.includes(key)) throw new Error(`${where}.${key} is not a known field`);
    const type = text(spec.type, `${where}.type`);
    if (!isActionType(type)) throw new Error(`${where}.type "${type}" is not an action type like ticket.move`);
    if (spec.undo === undefined && (spec.undoHow !== undefined || spec.undoRestores !== undefined)) {
      throw new Error(`${where}: undoHow and undoRestores describe the undo webhook, so they need undo`);
    }
    const readOnly = flag(spec.readOnly, `${where}.readOnly`);
    const undoRestores = flag(spec.undoRestores, `${where}.undoRestores`);
    return {
      type,
      description: text(spec.description, `${where}.description`),
      target: objectSchema(spec.target, `${where}.target`),
      payload: objectSchema(spec.payload, `${where}.payload`),
      webhook: text(spec.webhook, `${where}.webhook`),
      ...(spec.undo === undefined ? {} : { undo: text(spec.undo, `${where}.undo`) }),
      ...(spec.undoHow === undefined ? {} : { undoHow: text(spec.undoHow, `${where}.undoHow`) }),
      ...(undoRestores === undefined ? {} : { undoRestores }),
      ...(readOnly === undefined ? {} : { readOnly }),
    };
  });
  const duplicate = types.find((spec, i) => types.findIndex((other) => other.type === spec.type) !== i);
  if (duplicate) throw new Error(`${file}: ${duplicate.type} is listed twice`);
  const timeoutSeconds = doc.timeoutSeconds === undefined ? 30 : Number(doc.timeoutSeconds);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) throw new Error(`${file}: timeoutSeconds must be a positive number`);
  return { baseUrl: text(doc.baseUrl, `${file}: baseUrl`), secret, ...(token ? { token } : {}), types, timeoutMs: timeoutSeconds * 1000 };
}
