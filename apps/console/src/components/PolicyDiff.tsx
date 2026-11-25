import { diffLines, type DiffLine } from '@trimtab/core/domain';
import { api } from '../api.ts';
import { useResource } from '../lib/resource.ts';
import { ErrorNote } from './page.tsx';

/** Lines kept around each change, so it can be read in place. */
const CONTEXT_LINES = 2;

type VisibleLine = DiffLine | { kind: 'folded'; count: number };

/** The changed lines with a little context; long unchanged stretches are folded. */
function visibleLines(lines: DiffLine[]): VisibleLine[] {
  const near = lines.map((_, i) => lines.slice(Math.max(0, i - CONTEXT_LINES), i + CONTEXT_LINES + 1).some((line) => line.kind !== 'same'));
  const result: VisibleLine[] = [];
  lines.forEach((line, i) => {
    if (near[i]) return void result.push(line);
    const last = result.at(-1);
    if (last?.kind === 'folded') last.count++;
    else result.push({ kind: 'folded', count: 1 });
  });
  return result;
}

const MARKS = { same: ' ', added: '+', removed: '-' } as const;

/** Two versions of a policy's YAML, line by line: removed lines in red, added in green. */
export function PolicyDiff({ before, after, label }: { before: string; after: string; label: string }) {
  const lines = diffLines(before, after);
  return (
    <div className="policy-diff">
      <p className="muted small">
        {label}: {lines.some((line) => line.kind !== 'same') ? 'removed lines in red, added lines in green.' : 'the same text.'}
      </p>
      <pre className="diff" aria-label={label}>
        {visibleLines(lines).map((line, i) =>
          line.kind === 'folded' ? (
            <span key={i} className="diff-folded">
              {`… ${line.count} unchanged line${line.count === 1 ? '' : 's'}`}
            </span>
          ) : (
            <span key={i} className={`diff-${line.kind}`}>
              {`${MARKS[line.kind]} ${line.text}`}
            </span>
          ),
        )}
      </pre>
    </div>
  );
}

/** A proposed source compared with the stored version it would replace (ADR 0019). */
export function PolicyChangeDiff({ source, replaces }: { source: string; replaces: number }) {
  const base = useResource(`policy-version-${replaces}`, () => api.policyVersion(replaces));
  if (base.error) return <ErrorNote error={base.error} />;
  if (!base.data) return <p className="muted">Loading…</p>;
  return <PolicyDiff before={base.data.source} after={source} label={`Compared with version ${replaces} (${base.data.version}), which it replaces`} />;
}
