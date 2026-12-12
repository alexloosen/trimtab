import type { VerificationArtifact } from '@trimtab/core';
import { useState } from 'react';
import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { Disclosure } from './ui/Primitives.tsx';
import { ActorName, Time } from './values.tsx';

function statusBadge(status: VerificationArtifact['status']): { text: string; cls: string } {
  if (status === 'passed') return { text: 'Reported pass', cls: 'pr-check-pass' };
  if (status === 'failed') return { text: 'Reported failure', cls: 'pr-check-fail' };
  return { text: 'Evidence', cls: 'pr-check-none' };
}

function VerificationCard({ item: summary, compact }: { item: VerificationArtifact; compact: boolean }) {
  const [detail, setDetail] = useState<VerificationArtifact>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const item = detail ?? summary;
  async function loadDetail() {
    setBusy(true);
    setError(undefined);
    try {
      const [full] = await api.verificationDetail(item.caseId, item.id);
      if (!full) throw new Error('Evidence unavailable');
      setDetail(full);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }
  const badge = statusBadge(item.status);
  return (
    <article className={compact ? 'verification-card compact' : 'card verification-card'}>
      <header className="message-head">
        <span className={`badge ${badge.cls}`}>{badge.text}</span>
        <span className="badge">{item.kind}</span>
        <strong>{item.summary}</strong>
        {item.headSha && (
          <code className="muted small" title={item.headSha}>
            {item.headSha.slice(0, 7)}
          </code>
        )}
        <span className="spacer" />
        <span className="muted small">
          by <ActorName actor={item.recordedBy} /> <Time iso={item.createdAt} />
        </span>
      </header>

      {item.diffStats && (
        <div className="diff-stats small" style={{ marginTop: 6 }}>
          <span>{item.diffStats.filesChanged} files</span>
          <span className="diff-stat-add">+{item.diffStats.additions}</span>
          <span className="diff-stat-del">−{item.diffStats.deletions}</span>
        </div>
      )}

      {item.checks.length > 0 && (
        <div className="pr-checks-list" style={{ marginTop: 8 }}>
          {item.checks.map((check, idx) => {
            const tone = check.status === 'passed' ? 'pass' : check.status === 'failed' ? 'fail' : 'pending';
            return (
              <div key={`${check.name}-${idx}`} className={`pr-check-item pr-check-${tone}`}>
                <span className="pr-check-dot" aria-hidden="true" />
                <span className="pr-check-name">{check.name}</span>
                {check.command && <code className="muted small">{check.command}</code>}
                <span className="spacer" />
                {check.durationMs != null && <span className="muted small">{(check.durationMs / 1000).toFixed(1)}s</span>}
                <span className="badge small">{check.status}</span>
                {check.output && (
                  <Disclosure title="Output">
                    <pre className="verification-output">{check.output}</pre>
                  </Disclosure>
                )}
              </div>
            );
          })}
        </div>
      )}

      {item.touchedPaths.length > 0 && (
        <Disclosure title={`Touched paths (${item.touchedPaths.length})`}>
          <ul className="verification-paths">
            {item.touchedPaths.map((p) => (
              <li key={p}>
                <code className="small">{p}</code>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}

      {item.previewUrl && (
        <p className="small" style={{ marginTop: 8 }}>
          <strong>Preview:</strong>{' '}
          <a href={item.previewUrl} target="_blank" rel="noreferrer">
            {item.previewUrl} ↗
          </a>
        </p>
      )}

      {error && <p role="alert">{error}</p>}
      {!detail && (item.screenshots.length > 0 || item.checks.length > 0) && (
        <button className="button small" onClick={loadDetail} disabled={busy}>{busy ? 'Loading…' : 'Load logs and screenshots'}</button>
      )}
      {detail && item.screenshots.length > 0 && (
        <div className="verification-screenshots">
          {item.screenshots.map((shot, idx) => {
            const src = shot.dataUrl || shot.url;
            if (!src) return null;
            return (
              <figure key={`${shot.label}-${idx}`} className="verification-shot">
                <img src={src} alt={shot.label} loading="lazy" />
                <figcaption className="muted small">
                  {shot.label}
                  {shot.url && (
                    <>
                      {' · '}
                      <a href={shot.url} target="_blank" rel="noreferrer">
                        Open ↗
                      </a>
                    </>
                  )}
                </figcaption>
              </figure>
            );
          })}
        </div>
      )}
    </article>
  );
}

/** Displays structured verification artifacts (checks, diff stats, screenshots, preview URLs) for a case. */
export function VerificationEvidence({
  caseId,
  items,
  compact = false,
}: {
  caseId: string;
  items?: VerificationArtifact[];
  compact?: boolean;
}) {
  const { version } = useRefresh();
  const res = useResource(items ? `verifications:skip:${caseId}` : `case-verifications:${caseId}:${version}`, () =>
    items ? Promise.resolve([]) : api.caseVerifications(caseId),
  );
  const list = items ?? res.data ?? [];
  if (list.length === 0) return null;
  const visible = compact ? list.slice(0, 2) : list;
  return (
    <div className="stack-xs">
      {visible.map((item) => (
        <VerificationCard key={item.id} item={item} compact={compact} />
      ))}
    </div>
  );
}
