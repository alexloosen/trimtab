/** A value a rule's condition accepts: one value, or any of a list. */
export type ConditionValue = string | boolean | readonly (string | boolean)[];

export interface PipelineRule {
  /** Unique within the pipeline; shown with every run it starts. */
  name: string;
  /** What the case is in once this rule fired, e.g. "Clarifying". */
  stage: string;
  on: string;
  /** Every attribute must match; an empty object matches every event of that name. */
  when: Record<string, ConditionValue>;
  /** The agent (and role) to start. */
  run: string;
  /** What that run is asked to do. */
  task: string;
}

export interface Pipeline {
  id: string;
  /** `<id>@<first 12 hex chars of the file's SHA-256>`, recorded with every run it starts. */
  version: string;
  description: string;
  /** Loops end here: no more runs are started for a case that had this many. */
  maxRunsPerCase: number;
  /** The model cost the pipeline's runs may have within a day; beyond it the pipeline pauses itself (ADR 0016). */
  maxUsdPerDay: number | null;
  rules: PipelineRule[];
}

export class PipelineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PipelineError';
  }
}
