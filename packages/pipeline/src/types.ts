/** A value a rule's condition accepts: one value, or any of a list. */
export type ConditionValue = string | boolean | readonly (string | boolean)[];

/** Deterministic action a pipeline rule can propose directly without launching an LLM run. */
export interface PipelineProposeSpec {
  type: 'pr.merge';
  /** Registered agent whose capability and identity the proposal is made under (e.g. `release`). */
  agent: string;
  /** Short reason recorded on the proposed action. */
  reason: string;
  /** Optional merge strategy for `pr.merge`. */
  method?: 'merge' | 'squash' | 'rebase';
}

export interface PipelineRule {
  /** Unique within the pipeline; shown with every run it starts. */
  name: string;
  /** What the case is in once this rule fired, e.g. "Clarifying". */
  stage: string;
  on: string;
  /** Every attribute must match; an empty object matches every event of that name. */
  when: Record<string, ConditionValue>;
  /** The agent (and role) to start when this rule launches an LLM run. */
  run?: string;
  /** What that run is asked to do. */
  task?: string;
  /** Deterministic action to propose directly instead of launching an LLM run. */
  propose?: PipelineProposeSpec;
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
