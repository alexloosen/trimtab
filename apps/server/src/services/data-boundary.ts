import { redactSensitiveText, ValidationError } from '@trimtab/core';

/** Rewriting an identifier could combine unrelated tickets or change what an agent acts on. */
export function requireSafeFields(...values: (string | null | undefined)[]): void {
  if (values.some(value => value && value !== redactSensitiveText(value))) {
    throw new ValidationError('Remove credentials and personal identifiers before submitting this value.');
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
