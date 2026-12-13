import { scanPayloadForGuardrails } from '@trimtab/core';

/** Inspect the entire input before truncation, so a cut through a credential cannot expose a prefix. */
export function externalSummary(input: string): string {
  const text = input.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim();
  if (!text || /\S+@\S+|\bbearer\s+|\b(?:token|password|secret|api[-_ ]?key|authorization)\s*[:=]|:\/\/\S+[?]/i.test(text) ||
      scanPayloadForGuardrails({ target: {}, payload: { text } }).length) return '[redacted]';
  return Array.from(text).slice(0, 500).join('');
}
