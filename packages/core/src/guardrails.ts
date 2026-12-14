import type { JsonObject, JsonValue } from './canonical-json.ts';

export const GUARDRAIL_ACTIONS = ['deny', 'escalate', 'off'] as const;
export type GuardrailAction = (typeof GUARDRAIL_ACTIONS)[number];

export const GUARDRAIL_KINDS = ['secret', 'pii'] as const;
export type GuardrailKind = (typeof GUARDRAIL_KINDS)[number];

export interface CustomGuardrailPattern {
  name: string;
  kind: GuardrailKind;
  pattern: string;
}

export interface GuardrailFinding {
  kind: GuardrailKind;
  rule: string;
  fieldPath: string;
  /** Redacted preview (never contains the full raw secret or PII value). */
  redacted: string;
}

export interface GuardrailScanOptions {
  scanSecrets?: boolean;
  scanPii?: boolean;
  customPatterns?: readonly CustomGuardrailPattern[];
  /** Field paths skipped during PII checks (e.g. `target.to` for `mail.send`). */
  skipPiiPaths?: readonly string[];
}

/** Default outbound action types scanned when a policy does not override `guardrails.match`. */
export const DEFAULT_GUARDRAIL_OUTBOUND_TYPES: readonly string[] = [
  'mail.send',
  'mail.draft',
  'pr.open',
  'pr.comment',
  'pr.review',
  'issue.comment',
];

interface BuiltinRule {
  name: string;
  kind: GuardrailKind;
  regex: RegExp;
  validate?: (match: string) => boolean;
}

/** Standard Luhn checksum validation to prevent false positives on arbitrary digit sequences. */
export function isValidLuhn(digits: string): boolean {
  if (digits.length < 13 || digits.length > 19 || !/^\d+$/.test(digits)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let digit = Number(digits[i]);
    if (doubleNext) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

/** Standard ISO 13616 mod-97 IBAN checksum validation to prevent false positives. */
export function isValidIban(raw: string): boolean {
  const cleaned = raw.replace(/\s+/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(cleaned)) return false;
  const rearranged = `${cleaned.slice(4)}${cleaned.slice(0, 4)}`;
  let remainder = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const ch = rearranged.charCodeAt(i);
    if (ch >= 48 && ch <= 57) {
      remainder = (remainder * 10 + (ch - 48)) % 97;
    } else if (ch >= 65 && ch <= 90) {
      const value = ch - 55;
      remainder = (remainder * 100 + value) % 97;
    } else {
      return false;
    }
  }
  return remainder === 1;
}

const SECRET_RULES: readonly BuiltinRule[] = [
  // An interrupted process can return only the beginning of a key. Hide the rest of that output.
  { name: 'private_key_pem', kind: 'secret', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END (?:RSA |EC |DSA |OPENSSH |ENCRYPTED |PGP )?PRIVATE KEY(?: BLOCK)?-----|$)/g },
  { name: 'aws_access_key', kind: 'secret', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  {
    name: 'github_token',
    kind: 'secret',
    regex: /\b(?:ghp_[A-Za-z0-9]{30,}|gho_[A-Za-z0-9]{30,}|ghu_[A-Za-z0-9]{30,}|ghs_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
  },
  { name: 'anthropic_api_key', kind: 'secret', regex: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { name: 'openai_api_key', kind: 'secret', regex: /\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: 'google_api_key', kind: 'secret', regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { name: 'slack_token', kind: 'secret', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { name: 'trimtab_token', kind: 'secret', regex: /tt[rsl]?_(?:[a-z][a-z0-9_]{0,39}\.)?[A-Za-z0-9_-]{20,}/g },
  { name: 'jwt_token', kind: 'secret', regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: 'bearer_credential', kind: 'secret', regex: /\b(?:Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi },
  { name: 'url_credential', kind: 'secret', regex: /:\/\/[^/\s?#@]+@/g },
  { name: 'credential_assignment', kind: 'secret', regex: /\b(?:password|passwd|(?:access[_-]?|refresh[_-]?)?token|secret|api[_-]?key|client[_-]?secret|signature|x-amz-signature)\b["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\s,;&]+)/gi },
];

const CREDENTIAL_FIELD = /^(?:password|passwd|(?:access[_-]?|refresh[_-]?)?token|secret|api[_-]?key|client[_-]?secret|authorization|cookie|set-cookie)$/i;

function containsCredential(key: string, value: JsonValue): boolean {
  // Settings events use a boolean to indicate that a secret was configured.
  return CREDENTIAL_FIELD.test(key) && value !== null && value !== '' && typeof value !== 'boolean';
}

const PII_RULES: readonly BuiltinRule[] = [
  {
    name: 'credit_card',
    kind: 'pii',
    regex: /\b(?:\d[ -]?){13,19}\b/g,
    validate: (match) => {
      const digits = match.replace(/[ -]/g, '');
      return isValidLuhn(digits);
    },
  },
  {
    name: 'us_ssn',
    kind: 'pii',
    regex: /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/g,
  },
  {
    name: 'iban',
    kind: 'pii',
    regex: /\b[A-Z]{2}\d{2}(?:[ ]?[A-Z0-9]){11,30}\b/g,
    validate: (match) => isValidIban(match),
  },
];

function redactPreview(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 10) return `${trimmed.slice(0, 4)}…[${trimmed.length} chars]`;
  return `[redacted ${trimmed.length} chars]`;
}

function compileCustomRules(customPatterns: readonly CustomGuardrailPattern[] | undefined): BuiltinRule[] {
  if (!customPatterns || customPatterns.length === 0) return [];
  const compiled: BuiltinRule[] = [];
  for (const item of customPatterns) {
    try {
      compiled.push({ name: item.name, kind: item.kind, regex: new RegExp(item.pattern, 'g') });
    } catch {
      // Invalid regexes are rejected by policy validation; ignore defensively here.
    }
  }
  return compiled;
}

function activeRules(options: GuardrailScanOptions): BuiltinRule[] {
  const rules: BuiltinRule[] = [];
  if (options.scanSecrets !== false) rules.push(...SECRET_RULES);
  if (options.scanPii !== false) rules.push(...PII_RULES);
  for (const custom of compileCustomRules(options.customPatterns)) {
    if (custom.kind === 'secret' && options.scanSecrets === false) continue;
    if (custom.kind === 'pii' && options.scanPii === false) continue;
    rules.push(custom);
  }
  return rules;
}

/**
 * Deterministically scans an action's target and payload for leaked secrets and PII patterns.
 * Returns redacted findings only; raw secret values are never included in the output.
 */
export function scanPayloadForGuardrails(
  input: { target: JsonObject; payload: JsonObject },
  options: GuardrailScanOptions = {},
): GuardrailFinding[] {
  const rules = activeRules(options);
  if (rules.length === 0) return [];
  const skipPii = new Set(options.skipPiiPaths ?? []);
  const findings: GuardrailFinding[] = [];
  const seen = new Set<string>();

  const scanString = (text: string, fieldPath: string) => {
    if (!text) return;
    for (const rule of rules) {
      if (rule.kind === 'pii' && skipPii.has(fieldPath)) continue;
      rule.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = rule.regex.exec(text)) !== null) {
        const raw = match[0];
        if (!raw) {
          rule.regex.lastIndex++;
          continue;
        }
        if (rule.validate && !rule.validate(raw)) continue;
        const dedupeKey = `${rule.kind}:${rule.name}:${fieldPath}`;
        if (!seen.has(dedupeKey)) {
          seen.add(dedupeKey);
          findings.push({
            kind: rule.kind,
            rule: rule.name,
            fieldPath,
            redacted: redactPreview(raw),
          });
        }
        break;
      }
    }
  };

  function walk(value: JsonValue, path: string) {
    if (typeof value === 'string' || typeof value === 'number') scanString(String(value), path);
    else if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${path}[${index}]`));
    else if (value !== null && typeof value === 'object') {
      for (const [key, child] of Object.entries(value)) {
        // Field names also appear in audit findings and error messages.
        scanString(key, path + '.[field]');
        const fieldPath = path + '.' + redactText(key, rules);
        if (options.scanSecrets !== false && containsCredential(key, child)) {
          findings.push({ kind: 'secret', rule: 'credential_field', fieldPath, redacted: '[redacted]' });
        }
        walk(child, fieldPath);
      }
    }
  }
  walk(input.target, 'target');
  walk(input.payload, 'payload');
  return findings;
}

function redactText(text: string, rules: readonly BuiltinRule[]): string {
  for (const rule of rules) {
    rule.regex.lastIndex = 0;
    text = text.replace(rule.regex, matched => rule.validate && !rule.validate(matched) ? matched : `[REDACTED:${rule.name}]`);
  }
  return text;
}

/** Free text only. Identifiers, paths and executable input must be rejected instead of rewritten. */
export function redactSensitiveText(text: string, options: GuardrailScanOptions = {}): string {
  return redactText(text, activeRules(options));
}

export function redactSensitiveData(data: JsonObject, options: GuardrailScanOptions = {}): JsonObject {
  const rules = activeRules(options);
  const transform = (value: JsonValue): JsonValue => {
    if (typeof value === 'string') return redactText(value, rules);
    if (typeof value === 'number') {
      const safe = redactText(String(value), rules);
      return safe === String(value) ? value : safe;
    }
    if (Array.isArray(value)) return value.map(transform);
    if (value !== null && typeof value === 'object') {
      return Object.fromEntries(Object.entries(value).map(([key, child]) => {
        const hide = options.scanSecrets !== false && containsCredential(key, child);
        return [redactText(key, rules), hide ? '[REDACTED:credential_field]' : transform(child)];
      }));
    }
    return value;
  };

  return transform(data) as JsonObject;
}

export function redactSecretsInPayload(
  input: { target: JsonObject; payload: JsonObject },
  customPatterns?: readonly CustomGuardrailPattern[],
): { target: JsonObject; payload: JsonObject } {
  const options = { scanPii: false, customPatterns };
  return { target: redactSensitiveData(input.target, options), payload: redactSensitiveData(input.payload, options) };
}
