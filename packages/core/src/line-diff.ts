export interface DiffLine {
  kind: 'same' | 'added' | 'removed';
  text: string;
}

/**
 * The lines of `after` compared with `before`, in order: unchanged lines, lines only `before` had
 * (removed) and lines only `after` has (added); removals come before the additions that replace them.
 * A longest-common-subsequence diff, quadratic in the number of lines: meant for policy files with a
 * few hundred lines, not for large documents. Line endings are normalized, so CRLF changes nothing.
 */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = splitLines(before);
  const b = splitLines(after);
  // common(i, j): length of the longest common subsequence of a[i..] and b[j..], row-major.
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  const common = (i: number, j: number) => table[i * width + j] ?? 0;
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      table[i * width + j] = a[i] === b[j] ? common(i + 1, j + 1) + 1 : Math.max(common(i + 1, j), common(i, j + 1));
    }
  }
  const lines: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    const removed = a[i];
    const added = b[j];
    // An equal line is kept as unchanged only if skipping it would lose common lines: an inserted
    // block that repeats lines below it (a new rule above a similar one) then reads as one addition.
    if (removed !== undefined && removed === added && common(i, j + 1) < common(i, j)) {
      lines.push({ kind: 'same', text: removed });
      i++;
      j++;
    } else if (removed !== undefined && (added === undefined || common(i + 1, j) >= common(i, j + 1))) {
      lines.push({ kind: 'removed', text: removed });
      i++;
    } else if (added !== undefined) {
      lines.push({ kind: 'added', text: added });
      j++;
    }
  }
  return lines;
}

function splitLines(text: string): string[] {
  if (text === '') return [];
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  // A final newline ends the last line; it doesn't start another one.
  if (lines.at(-1) === '') lines.pop();
  return lines;
}
