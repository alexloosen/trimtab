import type { PipelineEvent } from './events.ts';
import type { ConditionValue, Pipeline, PipelineRule } from './types.ts';

function accepts(condition: ConditionValue, value: string | boolean | undefined): boolean {
  return Array.isArray(condition) ? condition.includes(value as string | boolean) : condition === value;
}

/** The rules an event fires, in the order the file lists them. */
export function rulesFor(pipeline: Pipeline, event: PipelineEvent): PipelineRule[] {
  return pipeline.rules.filter(
    (rule) => rule.on === event.name && Object.entries(rule.when).every(([key, condition]) => accepts(condition, event.attributes[key])),
  );
}
