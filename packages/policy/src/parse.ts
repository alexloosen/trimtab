import { createHash } from 'node:crypto';
import { parsePolicyDraft } from './parse-draft.ts';
import type { Policy } from './types.ts';

export { parsePolicyDraft } from './parse-draft.ts';

/** Parses and validates a policy written in YAML. Throws PolicyError with the offending path. */
export function parsePolicy(source: string): Policy {
  const draft = parsePolicyDraft(source);
  // Line endings are normalized first, so a Windows checkout gets the same version as everyone else.
  const digest = createHash('sha256').update(source.replace(/\r\n/g, '\n'), 'utf8').digest('hex').slice(0, 12);
  return {
    ...draft,
    version: `${draft.id}@${digest}`,
  };
}
