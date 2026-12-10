import { createHash } from 'node:crypto';
import { parse } from 'yaml';
import { isPipelineEventName, PIPELINE_EVENT_NAMES, PIPELINE_EVENTS, type AttributeType } from './events.ts';
import { PipelineError, type ConditionValue, type Pipeline, type PipelineProposeSpec, type PipelineRule } from './types.ts';

const ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;
const DEFAULT_MAX_RUNS_PER_CASE = 12;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function requireString(value: unknown, path: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new PipelineError(`${path} must be a non-empty string`);
  return value.trim();
}

function requireId(value: unknown, path: string): string {
  const id = requireString(value, path);
  if (!ID_PATTERN.test(id)) throw new PipelineError(`${path} "${id}" must be lower case letters, digits, ".", "_" or "-"`);
  return id;
}

function rejectUnknownKeys(record: Record<string, unknown>, allowed: readonly string[], path: string): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) throw new PipelineError(`${path}.${key} is not a known field`);
  }
}

function parseCondition(value: unknown, type: AttributeType, path: string): ConditionValue {
  const values = Array.isArray(value) ? value : [value];
  if (values.length === 0) throw new PipelineError(`${path} must name at least one value`);
  for (const item of values) {
    if (typeof item !== type) throw new PipelineError(`${path} must be a ${type}${Array.isArray(value) ? ' or a list of them' : ''}`);
  }
  return Array.isArray(value) ? (values as (string | boolean)[]) : (value as string | boolean);
}

const PROPOSE_TYPES = ['pr.merge'] as const;
const MERGE_METHODS = ['merge', 'squash', 'rebase'] as const;

function parsePropose(raw: unknown, path: string): PipelineProposeSpec {
  if (!isRecord(raw)) throw new PipelineError(`${path} must be a mapping`);
  rejectUnknownKeys(raw, ['type', 'agent', 'reason', 'method'], path);
  const type = requireString(raw.type, `${path}.type`);
  if (!(PROPOSE_TYPES as readonly string[]).includes(type)) {
    throw new PipelineError(`${path}.type "${type}" is not supported; supported: ${PROPOSE_TYPES.join(', ')}`);
  }
  const agent = requireId(raw.agent, `${path}.agent`);
  const reason = requireString(raw.reason, `${path}.reason`);
  let method: PipelineProposeSpec['method'];
  if (raw.method !== undefined) {
    const candidate = requireString(raw.method, `${path}.method`);
    if (!(MERGE_METHODS as readonly string[]).includes(candidate)) {
      throw new PipelineError(`${path}.method "${candidate}" must be one of ${MERGE_METHODS.join(', ')}`);
    }
    method = candidate as PipelineProposeSpec['method'];
  }
  return {
    type: type as PipelineProposeSpec['type'],
    agent,
    reason,
    ...(method ? { method } : {}),
  };
}

function parseRule(raw: unknown, path: string): PipelineRule {
  if (!isRecord(raw)) throw new PipelineError(`${path} must be a mapping`);
  rejectUnknownKeys(raw, ['name', 'stage', 'on', 'when', 'run', 'task', 'propose'], path);
  const on = requireString(raw.on, `${path}.on`);
  if (!isPipelineEventName(on)) throw new PipelineError(`${path}.on "${on}" is not an event; events: ${PIPELINE_EVENT_NAMES.join(', ')}`);
  const attributes: Record<string, AttributeType> = PIPELINE_EVENTS[on];
  const when: Record<string, ConditionValue> = {};
  if (raw.when !== undefined) {
    if (!isRecord(raw.when)) throw new PipelineError(`${path}.when must be a mapping`);
    for (const [key, value] of Object.entries(raw.when)) {
      const type = attributes[key];
      if (!type) {
        throw new PipelineError(`${path}.when.${key}: ${on} has no attribute ${key}; it has ${Object.keys(attributes).join(', ') || 'none'}`);
      }
      when[key] = parseCondition(value, type, `${path}.when.${key}`);
    }
  }
  const hasPropose = raw.propose !== undefined;
  const hasRun = raw.run !== undefined || raw.task !== undefined;
  if (hasPropose && hasRun) {
    throw new PipelineError(`${path} may set either run/task or propose, not both`);
  }
  if (!hasPropose && !hasRun) {
    throw new PipelineError(`${path} must set either run and task, or propose`);
  }
  const base = {
    name: requireId(raw.name, `${path}.name`),
    stage: requireString(raw.stage, `${path}.stage`),
    on,
    when,
  };
  if (hasPropose) {
    return { ...base, propose: parsePropose(raw.propose, `${path}.propose`) };
  }
  return {
    ...base,
    run: requireId(raw.run, `${path}.run`),
    task: requireString(raw.task, `${path}.task`),
  };
}

/** Parses and validates a pipeline file. Throws PipelineError naming the first problem. */
export function parsePipeline(source: string): Pipeline {
  let doc: unknown;
  try {
    doc = parse(source);
  } catch (error) {
    throw new PipelineError(`Not valid YAML: ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!isRecord(doc)) throw new PipelineError('A pipeline file must be a mapping');
  rejectUnknownKeys(doc, ['id', 'description', 'maxRunsPerCase', 'maxUsdPerDay', 'rules'], 'pipeline');
  const id = requireId(doc.id, 'pipeline.id');
  const maxRunsPerCase = doc.maxRunsPerCase ?? DEFAULT_MAX_RUNS_PER_CASE;
  if (typeof maxRunsPerCase !== 'number' || !Number.isInteger(maxRunsPerCase) || maxRunsPerCase < 1) {
    throw new PipelineError('pipeline.maxRunsPerCase must be a positive whole number');
  }
  const maxUsdPerDay = doc.maxUsdPerDay ?? null;
  if (maxUsdPerDay !== null && (typeof maxUsdPerDay !== 'number' || !(maxUsdPerDay > 0))) {
    throw new PipelineError('pipeline.maxUsdPerDay must be a positive number');
  }
  if (!Array.isArray(doc.rules) || doc.rules.length === 0) throw new PipelineError('pipeline.rules must be a non-empty list');
  const rules = doc.rules.map((rule: unknown, i) => parseRule(rule, `pipeline.rules[${i}]`));
  const names = new Set<string>();
  for (const rule of rules) {
    if (names.has(rule.name)) throw new PipelineError(`pipeline.rules: the name ${rule.name} is used twice`);
    names.add(rule.name);
  }
  // Line endings are normalized first, so a Windows checkout gets the same version as everyone else.
  const digest = createHash('sha256').update(source.replace(/\r\n/g, '\n'), 'utf8').digest('hex').slice(0, 12);
  return {
    id,
    version: `${id}@${digest}`,
    description: typeof doc.description === 'string' ? doc.description.trim() : '',
    maxRunsPerCase,
    maxUsdPerDay,
    rules,
  };
}

/** The agents a pipeline starts that have no role definition; empty if all of them have one. */
export function unknownRoles(pipeline: Pipeline, roles: Iterable<string>): string[] {
  const known = new Set(roles);
  return [...new Set(pipeline.rules.flatMap((rule) => (rule.run ? [rule.run] : [])))].filter((role) => !known.has(role));
}
