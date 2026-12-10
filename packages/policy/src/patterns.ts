/** Action type patterns: `*` matches one dotted segment, `**` any number of segments. */
export const TYPE_PATTERN = /^(\*\*|\*|[a-z][a-z0-9_]*)(\.(\*\*|\*|[a-z][a-z0-9_]*))*$/;

export function matchesActionType(pattern: string, actionType: string): boolean {
  return matchSegments(pattern.split('.'), actionType.split('.'));
}

function matchSegments(pattern: string[], segments: string[]): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) return segments.length === 0;
  if (head === '**') {
    for (let skip = 0; skip <= segments.length; skip += 1) {
      if (matchSegments(rest, segments.slice(skip))) return true;
    }
    return false;
  }
  const [segment, ...remaining] = segments;
  if (segment === undefined) return false;
  return (head === '*' || head === segment) && matchSegments(rest, remaining);
}

/** Target value patterns: `*` matches any characters, everything else literally. */
export function matchesValue(pattern: string, value: unknown): boolean {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const escaped = pattern.split('*').map((part) => part.replace(/[.+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`^${escaped.join('.*')}$`, 's').test(String(value));
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
}

/**
 * Relative file path glob matcher for path-aware policy rules (Phase 8.3):
 * `**` matches zero or more path segments (including `/`), `*` matches any characters within a segment.
 */
export function matchesPath(pattern: string, filePath: string): boolean {
  const normPattern = normalizePath(pattern);
  const normPath = normalizePath(filePath);
  if (!normPattern || !normPath) return false;
  return matchPathSegments(normPattern.split('/'), normPath.split('/'));
}

function matchPathSegments(pattern: string[], segments: string[]): boolean {
  const [head, ...rest] = pattern;
  if (head === undefined) return segments.length === 0;
  if (head === '**') {
    for (let skip = 0; skip <= segments.length; skip += 1) {
      if (matchPathSegments(rest, segments.slice(skip))) return true;
    }
    return false;
  }
  const [segment, ...remaining] = segments;
  if (segment === undefined) return false;
  return matchesValue(head, segment) && matchPathSegments(rest, remaining);
}
