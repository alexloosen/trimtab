import type {
  PullRequestCheck,
  PullRequestChecksOverall,
  PullRequestEventKind,
  PullRequestFile,
  PullRequestInspection,
  PullRequestReviewGate,
  PullRequestReviewStatus,
  PullRequestReviewVerdict,
  PullRequestWithEvents,
} from '@trimtab/core';
import { githubBranchUrl, githubCommitUrl, shortSha } from '@trimtab/core/domain';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { useRefresh } from '../lib/refresh.ts';
import { useResource } from '../lib/resource.ts';
import { canWork, useSession } from '../lib/session.ts';
import { ExpandableText } from './ActionFields.tsx';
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

function reviewBadgeFor(status: PullRequestReviewStatus, gate?: PullRequestReviewGate): { text: string; cls: string } | null {
  if (status === 'changes_requested') return { text: 'Changes requested', cls: 'pr-check-pending' };
  if (gate?.reviewerActive) return { text: 'Automated review running…', cls: 'pr-check-pending' };
  if (gate?.stalled) return { text: 'Auto-review stalled', cls: 'pr-check-fail' };
  if (status === 'approved' && !gate?.blocked) return { text: 'Auto-review approved', cls: 'pr-check-pass' };
  if (gate?.required) return { text: 'Pending automated review', cls: 'pr-check-pending' };
  return null;
}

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

function ReviewForm({
  pullRequestId,
  earlierFeedback,
  headSha,
  gate,
  localOnly,
  onSubmitted,
}: {
  pullRequestId: string;
  earlierFeedback?: string;
  headSha: string | null;
  gate?: PullRequestReviewGate;
  localOnly: boolean;
  onSubmitted: () => void;
}) {
  const toast = useToast();
  const defaultVerdict: PullRequestReviewVerdict = headSha && !localOnly ? 'changes_requested' : 'comment';
  const [verdict, setVerdict] = useState<PullRequestReviewVerdict>(defaultVerdict);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const approveBlocked = (gate?.blocked === true && !gate.overridable) || !headSha;
  const blocked = busy || (verdict !== 'comment' && !headSha) ||
    (verdict === 'approve' ? approveBlocked : !body.trim());

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (verdict === 'approve' && approveBlocked) {
      setError(gate?.reason ?? 'Waiting for automated review to finish before approving.');
      return;
    }
    if (verdict !== 'comment' && !headSha) {
      setError('Refresh and review the current commit.');
      return;
    }
    if (verdict !== 'approve' && !body.trim()) {
      setError('Write a comment explaining your feedback.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const posted = await api.submitPullRequestReview(pullRequestId, { verdict, body: body.trim(), headSha: headSha ?? undefined });
      setBody('');
      setVerdict(defaultVerdict);
      if (posted.startedRevision === 'trimtab' && posted.kind === 'comment') {
        toast.info('GitHub accepted a comment only. Trimtab recorded the change request and started the implementer.');
      } else if (posted.startedRevision === 'trimtab') {
        toast.success('Changes requested. Trimtab started the implementer on this pull request.');
      } else if (posted.routedToWorkflow) {
        toast.success('Changes requested. The merge was returned to the workflow.');
      } else if (posted.kind === 'comment' && verdict === 'changes_requested') {
        toast.info('GitHub accepted a comment only. Trimtab recorded the change request and blocked this commit.');
      } else if (localOnly) {
        toast.success('Feedback saved in Trimtab only.');
      } else if (posted.kind === 'comment' && verdict === 'approve' && posted.verdict === 'approved') {
        toast.info('GitHub accepted a comment only. Trimtab recorded your approval override on this commit.');
      } else if (posted.kind === 'comment' && verdict !== 'comment') {
        toast.info('GitHub accepted a comment only. No formal review was recorded.');
      } else {
        toast.success(verdict === 'changes_requested' ? 'Changes requested on pull request.' : verdict === 'approve' ? 'Pull request approved.' : 'Comment posted.');
      }
      onSubmitted();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="pr-review-form" onSubmit={submit}>
      <label className="field">
        <span>Review outcome</span>
        <select value={verdict} disabled={busy} onChange={event => {
          const outcome = event.target.value;
          if (outcome === 'approve' || outcome === 'changes_requested' || outcome === 'comment') {
            setVerdict(outcome);
            setError(null);
          }
        }}>
          <option value="changes_requested" disabled={!headSha}>Request changes (starts agent revision)</option>
          <option value="comment">Comment only (note, no agent run)</option>
          <option value="approve" disabled={approveBlocked}>
            {gate?.overridable ? 'Approve this commit (override automated review)' : 'Approve this commit'}
          </option>
        </select>
      </label>
      <p className="small muted">
        {verdict === 'approve'
          ? gate?.overridable
            ? 'Overrides the automated reviewer findings on this commit and unlocks merge queueing. Merging still requires a separate decision.'
            : 'Approves the current commit as a reviewer. Merging requires a separate decision.'
          : verdict === 'changes_requested' ? 'Starts an agent revision on this commit right away and cancels any pending merge.'
          : 'Adds a note on the pull request without starting an agent or changing review status.'}
      </p>
      {earlierFeedback && headSha && !body && <button className="button small" type="button" disabled={busy} onClick={() => {
        setVerdict('changes_requested');
        setBody(earlierFeedback);
        setError(null);
      }}>Use earlier feedback</button>}
      {localOnly && <p className="hint small">GitHub is not connected. Feedback will be recorded in Trimtab.</p>}
      {!headSha && <p className="hint small">Only comments are available until the current commit is known.</p>}
      <textarea
        aria-label="Review feedback"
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
        <button
          type="submit"
          className={verdict === 'changes_requested' ? 'button small danger' : 'button small primary'}
          disabled={blocked}
        >
          {busy ? 'Submitting…' : verdict === 'changes_requested' ? 'Request changes' : localOnly ? 'Save in Trimtab'
            : verdict === 'approve' ? 'Approve pull request' : 'Post comment'}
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
  embedded = false,
}: {
  pull: PullRequestWithEvents;
  compact?: boolean;
  embedded?: boolean;
}) {
  const { version, bump } = useRefresh();
  const { user } = useSession();
  const [showDiff, setShowDiff] = useState(false);
  const inspection = useResource<PullRequestInspection>(
    `pr-inspect:${pull.id}:${pull.headSha}:${version}:${showDiff}`, () => api.inspectPullRequest(pull.id, showDiff), 30_000,
  );
  const [selectedFile, setSelectedFile] = useState<string>('__all__');

  const data = inspection.data;
  const currentPull = data?.pullRequest ?? pull;
  const events = currentPull.events ?? pull.events;
  const files = data?.files ?? [];
  const checks = [...(data?.checks ?? [])].sort((a, b) => Number(checkTone(b) === 'fail') - Number(checkTone(a) === 'fail'));
  const commits = data?.commits ?? [];
  const overall = OVERALL_LABEL[data?.checksOverall ?? 'none'];
  const reviewGate = currentPull.reviewGate;
  const reviewBadge = currentPull.state === 'open'
    ? reviewBadgeFor(currentPull.changesRequested ? 'changes_requested' : currentPull.reviewStatus, reviewGate) : null;
  const changed = currentPull.reviewedHeadSha && currentPull.reviewedHeadSha !== currentPull.headSha;
  const blockers = [
    changed && (reviewGate?.reviewerActive ? 'The commit changed. Automated review is running.'
      : 'The commit changed. Request a fresh review.'),
    !changed && reviewGate?.blocked && (reviewGate.reason ?? 'Waiting for automated review.'),
    data?.protection?.blocker,
  ].filter((reason): reason is string => !!reason);
  const prBody = data?.body?.trim() || null;
  const longPrBody = Boolean(prBody && (prBody.length > 260 || prBody.split('\n').length > 5));
  const visibleFiles = selectedFile === '__all__' ? files : files.filter((file) => file.filename === selectedFile);
  const mayReview = canWork(user, 'approver', pull.repo) && pull.state === 'open' && currentPull.state === 'open';
  const earlier = events.findLast(event => event.kind === 'comment' && !event.verdict && !event.fromTrimtab &&
    event.author === user.id && Boolean(event.body?.trim()));
  const earlierText = earlier?.body?.replace(/^Comment only · /, '').trim();
  const localOnly = data?.live === false && data.error === null;
  const review = <ReviewForm key={`${currentPull.headSha ?? ''}:${localOnly}`} headSha={currentPull.headSha} pullRequestId={pull.id}
    earlierFeedback={earlierText || undefined}
    gate={reviewGate} localOnly={localOnly} onSubmitted={bump} />;

  return (
    <article className={compact ? 'pr-inspector compact' : 'card message pr-inspector'}>
      <header className="message-head">
        <span className={`badge status pr-${pull.state}`}>{data?.draft && pull.state === 'open' ? 'draft' : pull.state}</span>
        <strong>
          <a href={pull.url} target="_blank" rel="noreferrer">
            {pull.repo}#{pull.number}
          </a>
        </strong>
        {data?.title && <span className="pr-title">{data.title}</span>}
        <span className="muted small">
          <a href={githubBranchUrl(pull.repo, pull.head)} target="_blank" rel="noreferrer">
            <code>{pull.head}</code>
          </a>{' '}
          →{' '}
          <a href={githubBranchUrl(pull.repo, pull.base)} target="_blank" rel="noreferrer">
            <code>{pull.base}</code>
          </a>
        </span>
        {reviewBadge && <span className={`badge ${reviewBadge.cls}`}>{reviewBadge.text}</span>}
        <span className="spacer" />
        {data?.live && (
          <>
            <span className={`badge ${overall.cls}`}>{overall.text}</span>
            {data.changedFiles !== undefined && (
              <span className="diff-stats small">
                <span>{data.changedFiles} {data.changedFiles === 1 ? 'file' : 'files'}</span>
                {data.additions !== undefined && <span className="diff-stat-add">+{data.additions}</span>}
                {data.deletions !== undefined && <span className="diff-stat-del">−{data.deletions}</span>}
              </span>
            )}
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

      <p className="small muted" style={{ margin: 0 }}>
        Commit {currentPull.headSha ? (
          <a href={githubCommitUrl(pull.repo, currentPull.headSha)} target="_blank" rel="noreferrer" title={currentPull.headSha}>
            <code>{shortSha(currentPull.headSha)}</code>
          </a>
        ) : 'unknown'}
        {' · '}
        Reviewed <code title={currentPull.reviewedHeadSha ?? undefined}>
          {currentPull.reviewedHeadSha ? shortSha(currentPull.reviewedHeadSha) : 'none'}
        </code>
      </p>
      {blockers.length > 0 && (
        <div className="callout warn small">
          {[...new Set(blockers)].map(reason => <div key={reason}>{reason}</div>)}
        </div>
      )}
      {currentPull.reviewSummary && (reviewGate?.blocked || currentPull.reviewStatus !== 'changes_requested' || pull.state !== 'open') &&
        <p className="small" style={{ margin: 0 }}><strong>Reviewer findings:</strong> {currentPull.reviewSummary}</p>}
      {data?.protection && !data.protection.blocker && (
        <p className="hint">Required GitHub checks and independent review passed for this commit.</p>
      )}
      {data?.live && data.planScope && (
        <p className="small" style={{ margin: 0 }}>
          Approved plan revision {data.planScope.revision} · {data.planScope.outside.length}{' '}
          {data.planScope.outside.length === 1 ? 'path' : 'paths'} outside scope
          {data.planScope.outside.length > 0 && ` (${data.planScope.outside.join(', ')})`}
        </p>
      )}
      {!reviewGate?.blocked && currentPull.reviewStatus === 'changes_requested' && pull.state === 'open' && (
        <div className="callout warn small" style={{ marginTop: 8 }}>
          <strong>Changes requested by automated review{currentPull.reviewedBy ? ` (${currentPull.reviewedBy})` : ''}:</strong>{' '}
          {currentPull.reviewSummary ?? 'Review the findings below before approving.'}
        </div>
      )}

      {prBody && (
        longPrBody ? (
          <Disclosure title="Pull request description">
            <p className="mail-body">{prBody}</p>
          </Disclosure>
        ) : (
          <p className="mail-body pr-description">{prBody}</p>
        )
      )}

      {inspection.loading && !data && <p className="muted small">Loading diff and CI checks…</p>}
      {inspection.error && <p role="alert" className="callout warn">Pull request details unavailable. Check GitHub before deciding.</p>}
      {data?.error && <p className="muted small">Could not load live diff from GitHub: {data.error}</p>}

      {data?.live && checks.length > 0 && <ChecksList checks={checks} />}

      {data?.live && files.length > 0 && (
        <div className="pr-diff-section">
          <div className="row-between" style={{ gap: 8, flexWrap: 'wrap' }}>
            <span className="small muted">
              <strong>{files.length} {files.length === 1 ? 'changed file' : 'changed files'}</strong>
              {data.additions !== undefined && data.deletions !== undefined && (
                <>
                  {' · '}
                  <span className="diff-stat-add">+{data.additions}</span>{' '}
                  <span className="diff-stat-del">−{data.deletions}</span>
                </>
              )}
            </span>
            <button type="button" className="button small" onClick={() => setShowDiff((open) => !open)}>
              {showDiff ? 'Hide diff' : 'Inspect diff'}
            </button>
          </div>

          {showDiff && (
            <>
              <div className="pr-file-tabs" role="tablist" aria-label="Changed files" style={{ marginTop: 8 }}>
                <button
                  type="button"
                  className={selectedFile === '__all__' ? 'pr-file-tab active' : 'pr-file-tab'}
                  onClick={() => setSelectedFile('__all__')}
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
                      onClick={() => setSelectedFile(file.filename)}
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
              {!inspection.loading && (
                <div className="stack" style={{ marginTop: 10 }}>
                  {visibleFiles.map((file) => (
                    <FileDiffCard key={file.filename} file={file} />
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {!compact && data?.live && commits.length > 0 && (
        <Disclosure title={`Commits (${commits.length})`}>
          <ul className="pr-commits-list">
            {commits.map((commit) => {
              const commitHref = commit.url ?? (pull.url.startsWith('https://github.com/') ? githubCommitUrl(pull.repo, commit.sha) : null);
              return (
                <li key={commit.sha} className="small">
                  {commitHref ? (
                    <a href={commitHref} target="_blank" rel="noreferrer">
                      <code>{commit.sha.slice(0, 7)}</code>
                    </a>
                  ) : (
                    <code>{commit.sha.slice(0, 7)}</code>
                  )}{' '}
                  <span>{commit.message.split('\n')[0]}</span>{' '}
                  <span className="muted">by {commit.author}</span>
                </li>
              );
            })}
          </ul>
        </Disclosure>
      )}

      {events.length > 0 && (
        <ol className="pr-events">
          {events.map((event) => (
            <li key={event.id}>
              <p className="small">
                <span className="badge">{event.verdict === 'changes_requested' ? 'Changes requested' : KIND_LABELS[event.kind]}</span> <strong>{event.author}</strong>
                {event.fromTrimtab && <span className="muted"> (an agent, through Trimtab)</span>}{' '}
                <span className="muted">
                  <Time iso={event.occurredAt} />
                </span>
                {event.url && (
                  <>
                    {' · '}
                    <a href={event.url} target="_blank" rel="noreferrer">
                      GitHub ↗
                    </a>
                  </>
                )}
              </p>
              {event.body && <ExpandableText text={event.body} maxChars={340} maxLines={5} label="full comment" />}
            </li>
          ))}
        </ol>
      )}

      {!compact && events.length === 0 && !data?.live && <p className="muted small">No comments or reviews yet.</p>}

      {mayReview && (embedded ? (
        <details className="pr-feedback">
          <summary>Leave pull request feedback</summary>
          {review}
        </details>
      ) : review)}
    </article>
  );
}

/**
 * PR diff & CI check preview embedded directly inside ActionCard for `pr.merge`, `pr.comment`,
 * and `pr.review`. Uses full layout when unified inside Case Overview, compact in Inbox.
 */
export function ActionPullRequestPreview({
  caseId,
  repo,
  prNumber,
  pull,
  compact = true,
}: {
  caseId: string;
  repo: string;
  prNumber: number;
  pull?: PullRequestWithEvents | null;
  compact?: boolean;
}) {
  const { version } = useRefresh();
  const pulls = useResource(
    pull ? `case-prs:skip:${pull.id}` : `case-prs:${caseId}:${version}`,
    () => (pull ? Promise.resolve([]) : api.casePullRequests(caseId)),
  );
  const matched = pull ?? pulls.data?.find((candidate) => candidate.repo === repo && candidate.number === prNumber) ?? null;
  if (!matched) return null;
  return <PullRequestInspector pull={matched} compact={compact} embedded />;
}
