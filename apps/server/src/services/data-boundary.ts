import { redactSensitiveText, ValidationError } from '@trimtab/core';

/** Rewriting an identifier could combine unrelated tickets or change what an agent acts on. */
export function requireSafeFields(...values: (string | null | undefined)[]): void {
  if (values.some(value => value && value !== redactSensitiveText(value))) {
    throw new ValidationError('Remove credentials and personal identifiers before submitting this value.');
  }
}

/** n8n needs its one-use Wait signature intact. Exclude it only from the scan, never from delivery. */
export function requireSafeCallback(url: string): void {
  const parsed = URL.parse(url);
  const signedWait = parsed && /^\/webhook-waiting\/\d+$/.test(parsed.pathname)
    && /^\?signature=[a-f0-9]{64}$/.test(parsed.search)
    && url === parsed.origin + parsed.pathname + parsed.search;
  const address = signedWait ? parsed.origin + parsed.pathname : url;
  if (redactSensitiveText(address) !== address) {
    throw new ValidationError('The callback address must not contain credentials or personal data');
  }
}

/** A pilot only accepts public links. A signed query or fragment can itself grant access. */
export function requireSafeLink(url: string | null | undefined, restricted: boolean): void {
  if (!url) return;
  requireSafeFields(url);
  if (!URL.canParse(url)) throw new ValidationError('Enter a valid web address.');
  const parsed = new URL(url);
  if (parsed.username || parsed.password || (restricted && (parsed.search || parsed.hash))) {
    throw new ValidationError('Use a public link without credentials, query parameters or fragments.');
  }
}
