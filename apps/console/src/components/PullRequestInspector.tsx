import type {
  PullRequestCheck,
  PullRequestChecksOverall,
  PullRequestEventKind,
  PullRequestFile,
  PullRequestInspection,
  PullRequestReviewVerdict,
  PullRequestWithEvents,
} from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { can, useSession } from '../lib/session.ts';
import { Disclosure } from './ui/Primitives.tsx';
import { useToast } from './ui/Toast.tsx';
import { Time } from './values.tsx';

const KIND_LABELS: Record<PullRequestEventKind, string> = {
  comment: 'Comment',
  review: 'Review',
  merged: 'Merged',
  closed: 'Closed',
};

const FILE_BADGE: Record<PullRequestFile['status'], { short: string; cls: string }> = {
  added: { short: 'A', cls: 'diff-file-added' },
  modified: { short: 'M', cls: 'diff-file-modified' },
  removed: { short: 'D', cls: 'diff-file-removed' },
  renamed: { short: 'R', cls: 'diff-file-renamed' },
  copied: { short: 'C', cls: 'diff-file-renamed' },
  changed: { short: 'M', cls: 'diff-file-modified' },
};

const OVERALL_LABEL: Record<PullRequestChecksOverall, { text: string; cls: string }> = {
  passing: { text: 'Checks passing', cls: 'pr-check-pass' },
  failing: { text: 'Checks failing', cls: 'pr-check-fail' },
  pending: { text: 'Checks pending', cls: 'pr-check-pending' },
  none: { text: 'No CI checks', cls: 'pr-check-none' },
};

interface DiffLine {
  kind: 'hunk' | 'add' | 'del' | 'context' | 'meta';
  oldNum: number | null;
  newNum: number | null;
  text: string;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

function parseUnifiedPatch(patch: string): DiffLine[] {
  const lines = patch.split(/\r?\n/);
  const result: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  for (const line of lines) {
    const hunk = HUNK_HEADER.exec(line);
    if (hunk) {
      oldLine = Number(hunk[1]);
      newLine = Number(hunk[2]);
      result.push({ kind: 'hunk', oldNum: null, newNum: null, text: line });
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++')) {
      result.push({ kind: 'add', oldNum: null, newNum: newLine++, text: line });
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      result.push({ kind: 'del', oldNum: oldLine++, newNum: null, text: line });
    } else if (line.startsWith('\\')) {
      result.push({ kind: 'meta', oldNum: null, newNum: null, text: line });
    } else {
      result.push({ kind: 'context', oldNum: oldLine > 0 ? oldLine++ : null, newNum: newLine > 0 ? newLine++ : null, text: line });
    }
  }
  return result;
}

function checkTone(check: PullRequestCheck): 'pass' | 'fail' | 'pending' {
  if (check.conclusion === 'success' || check.conclusion === 'neutral' || check.conclusion === 'skipped') return 'pass';
  if (check.conclusion === 'failure' || check.conclusion === 'timed_out' || check.conclusion === 'cancelled' || check.conclusion === 'action_required') {
    return 'fail';
  }
  return 'pending';
}

function FileDiffCard({ file }: { file: PullRequestFile }) {
  const badge = FILE_BADGE[file.status];
  const lines = file.patch ? parseUnifiedPatch(file.patch) : null;
  return (
    <div className="diff-file-card">
      <div className="diff-file-head">
        <span className={`diff-status ${badge.cls}`} title={file.status}>
          {badge.short}
        </span>
        <code className="diff-filename">
          {file.previousFilename ? `${file.previousFilename} → ${file.filename}` : file.filename}
        </code>
        <span className="spacer" />
        <span className="diff-stats">
          {file.additions > 0 && <span className="diff-stat-add">+{file.additions}</span>}
          {file.deletions > 0 && <span className="diff-stat-del">−{file.deletions}</span>}
        </span>
      </div>
      {lines ? (
        <div className="diff-scroll">
          <table className="diff-table">
            <tbody>
              {lines.map((line, idx) => (
                <tr key={idx} className={`diff-row diff-row-${line.kind}`}>
                  <td className="diff-ln">{line.oldNum ?? ''}</td>
                  <td className="diff-ln">{line.newNum ?? ''}</td>
                  <td className="diff-code">{line.text}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="muted small" style={{ padding: '8px 12px' }}>
          Binary file or diff too large to display inline.
        </p>
      )}
    </div>
  );
}

function ChecksList({ checks }: { checks: PullRequestCheck[] }) {
  if (checks.length === 0) return null;
  return (
    <div className="pr-checks-list">
      {checks.map((check) => {
        const tone = checkTone(check);
        return (
          <div key={check.id} className={`pr-check-item pr-check-${tone}`}>
            <span className="pr-check-dot" aria-hidden="true" />
            <span className="pr-check-name">{check.name}</span>
            {check.summary && <span className="muted small pr-check-summary">{check.summary}</span>}
            <span className="spacer" />
            <span className="badge small">{check.conclusion ?? check.status}</span>
            {check.url && (
              <a className="small" href={check.url} target="_blank" rel="noreferrer">
                Logs ↗
              </a>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ReviewForm({ pullRequestId, onSubmitted }: { pullRequestId: string; onSubmitted: () => void }) {
  const toast = useToast();
  const [verdict, setVerdict] = useState<PullRequestReviewVerdict>('comment');
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (verdict !== 'approve' && !body.trim()) {
      setError('Write a comment explaining your feedback.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await api.submitPullRequestReview(pullRequestId, { verdict, body: body.trim() });
      setBody('');
      toast.success(verdict === 'changes_requested' ? 'Changes requested on pull request.' : verdict === 'approve' ? 'Pull request approved.' : 'Comment posted.');
      onSubmitted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="pr-review-form" onSubmit={submit}>
      <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
        <strong className="small">Review from Trimtab</strong>
        <div className="pr-verdict-group" role="group" aria-label="Review verdict">
          {(
            [
              ['comment', 'Comment'],
              ['changes_requested', 'Request changes'],
              ['approve', 'Approve'],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={verdict === id ? 'button small primary' : 'button small'}
              onClick={() => setVerdict(id)}
              disabled={busy}
            >
              {label}
            </button>
          ))}
        </div>
      </div>
      <textarea
        rows={3}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder={
          verdict === 'changes_requested'
            ? 'Explain what the implementer should change…'
            : verdict === 'approve'
              ? 'Optional approval note…'
              : 'Leave a review comment on this pull request…'
        }
        disabled={busy}
      />
      {error && (
        <p className="error-note" role="alert">
          {error}
        </p>
      )}
      <div className="row">
        <button type="submit" className={verdict === 'changes_requested' ? 'button small danger' : 'button small primary'} disabled={busy}>
          {busy ? 'Submitting…' : verdict === 'changes_requested' ? 'Request changes' : verdict === 'approve' ? 'Submit approval' : 'Post comment'}
        </button>
      </div>
    </form>
  );
}

/**
 * Full in-console pull request inspector: diff viewer, changed files, CI checks, commits, and
 * inline review actions — so approvers don't need to leave Trimtab for GitHub.
 */
export function PullRequestInspector({
  pull,
  compact = false,
}: {
  pull: PullRequestWithEvents;
  compact?: boolean;
}) {
  const { version, bump } = useRefresh();
  const { user } = useSession();
  const inspection = useResource<PullRequestInspection>(`pr-inspect:${pull.id}:${version}`, () => api.inspectPullRequest(pull.id), 30_000);
  const [selectedFile, setSelectedFile] = useState<string>('__all__');
  const [showDiff, setShowDiff] = useState(!compact);

  const data = inspection.data;
  const events = data?.pullRequest.events ?? pull.events;
  const files = data?.files ?? [];
  const checks = data?.checks ?? [];
  const commits = data?.commits ?? [];
  const overall = OVERALL_LABEL[data?.checksOverall ?? 'none'];
  const visibleFiles = selectedFile === '__all__' ? files : files.filter((file) => file.filename === selectedFile);
  const mayReview = can(user, 'approver') && pull.state === 'open';

  return (
    <article className={compact ? 'pr-inspector compact' : 'card message pr-inspector'}>
      <header className="message-head">
        <span className={`badge status pr-${pull.state}`}>{data?.draft && pull.state === 'open' ? 'draft' : pull.state}</span>
        <strong>
          {pull.repo}#{pull.number}
        </strong>
        {data?.title && <span className="pr-title">{data.title}</span>}
        <span className="muted small">
          <code>{pull.head}</code> → <code>{pull.base}</code>
        </span>
        <span className="spacer" />
        {data?.live && (
          <>
            <span className={`badge ${overall.cls}`}>{overall.text}</span>
            <span className="diff-stats small">
              <span>{data.changedFiles} {data.changedFiles === 1 ? 'file' : 'files'}</span>
              <span className="diff-stat-add">+{data.additions}</span>
              <span className="diff-stat-del">−{data.deletions}</span>
            </span>
          </>
        )}
        <a className="small muted" href={pull.url} target="_blank" rel="noreferrer">
          GitHub ↗
        </a>
        {!compact && (
          <span className="muted small">
            opened <Time iso={pull.createdAt} />
          </span>
        )}
      </header>

      {inspection.loading && !data && <p className="muted small">Loading diff and CI checks…</p>}
      {data?.error && <p className="muted small">Could not load live diff from GitHub: {data.error}</p>}

      {data?.live && checks.length > 0 && <ChecksList checks={checks} />}

      {data?.live && files.length > 0 && (
        <div className="pr-diff-section">
          <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <div className="pr-file-tabs" role="tablist" aria-label="Changed files">
              <button
                type="button"
                className={selectedFile === '__all__' ? 'pr-file-tab active' : 'pr-file-tab'}
                onClick={() => {
                  setSelectedFile('__all__');
                  setShowDiff(true);
                }}
              >
                All files ({files.length})
              </button>
              {files.map((file) => {
                const badge = FILE_BADGE[file.status];
                return (
                  <button
                    key={file.filename}
                    type="button"
                    className={selectedFile === file.filename ? 'pr-file-tab active' : 'pr-file-tab'}
                    onClick={() => {
                      setSelectedFile(file.filename);
                      setShowDiff(true);
                    }}
                  >
                    <span className={`diff-status ${badge.cls}`}>{badge.short}</span>
                    <span>{file.filename.split('/').at(-1)}</span>
                    <span className="diff-stats">
                      {file.additions > 0 && <span className="diff-stat-add">+{file.additions}</span>}
                      {file.deletions > 0 && <span className="diff-stat-del">−{file.deletions}</span>}
                    </span>
                  </button>
                );
              })}
            </div>
            {compact && (
              <button type="button" className="button small" onClick={() => setShowDiff((open) => !open)}>
                {showDiff ? 'Hide diff' : 'Inspect diff'}
              </button>
            )}
          </div>

          {showDiff && (
            <div className="stack" style={{ marginTop: 10 }}>
              {visibleFiles.map((file) => (
                <FileDiffCard key={file.filename} file={file} />
              ))}
            </div>
          )}
        </div>
      )}

      {!compact && data?.live && commits.length > 0 && (
        <Disclosure title={`Commits (${commits.length})`}>
          <ul className="pr-commits-list">
            {commits.map((commit) => (
              <li key={commit.sha} className="small">
                <code>{commit.sha.slice(0, 7)}</code>{' '}
                <span>{commit.message.split('\n')[0]}</span>{' '}
                <span className="muted">by {commit.author}</span>
              </li>
            ))}
          </ul>
        </Disclosure>
      )}

      {events.length > 0 && (
        <ol className="pr-events">
          {events.map((event) => (
            <li key={event.id}>
              <p className="small">
                <span className="badge">{KIND_LABELS[event.kind]}</span> <strong>{event.author}</strong>
                {event.fromTrimtab && <span className="muted"> (an agent, through Trimtab)</span>}{' '}
                <span className="muted">
                  <Time iso={event.occurredAt} />
                </span>
              </p>
              {event.body && <p className="mail-body">{event.body}</p>}
            </li>
          ))}
        </ol>
      )}

      {!compact && events.length === 0 && !data?.live && <p className="muted small">No comments or reviews yet.</p>}

      {!compact && mayReview && <ReviewForm pullRequestId={pull.id} onSubmitted={bump} />}
    </article>
  );
}

/**
 * Compact PR diff & CI check preview embedded directly inside ActionCard for `pr.merge`, `pr.comment`,
 * and `pr.open` so approvers can review code changes right inside the Inbox.
 */
export function ActionPullRequestPreview({ caseId, repo, prNumber }: { caseId: string; repo: string; prNumber: number }) {
  const { version } = useRefresh();
  const pulls = useResource(`case-prs:${caseId}:${version}`, () => api.casePullRequests(caseId));
  const matched = pulls.data?.find((candidate) => candidate.repo === repo && candidate.number === prNumber);
  if (!matched) return null;
  return <PullRequestInspector pull={matched} compact />;
}
