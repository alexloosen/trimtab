import type { Case, CaseArtifact } from '@trimtab/core';
import { useState, type FormEvent } from 'react';
import { api } from '../api.ts';
import { Modal } from './ui/Modal.tsx';
import { useToast } from './ui/Toast.tsx';

function metaText(artifact: CaseArtifact, key: string): string | null {
  const val = artifact.meta[key];
  return typeof val === 'string' && val !== '' ? val : null;
}

function LinkTicketModal({
  open,
  caseRecord,
  onSaved,
  onClose,
}: {
  open: boolean;
  caseRecord: Case;
  onSaved: () => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [url, setUrl] = useState(caseRecord.url ?? '');
  const [externalRef, setExternalRef] = useState(caseRecord.externalRef ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.updateCaseLink(caseRecord.id, {
        url: url.trim() || null,
        externalRef: externalRef.trim() || null,
      });
      toast.success('External ticket link saved.');
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open={open}
      title={caseRecord.url || caseRecord.externalRef ? 'Edit external ticket link' : 'Attach external ticket'}
      subtitle="Link a ClickUp task, GitHub issue, or Jira ticket so it stays visible across every tab."
      onClose={busy ? () => undefined : onClose}
      footer={
        <>
          <button type="button" className="button" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" form="link-ticket-form" className="button primary" disabled={busy}>
            {busy ? 'Saving…' : 'Save link'}
          </button>
        </>
      }
    >
      <form id="link-ticket-form" className="stack" onSubmit={submit}>
        <label className="field">
          <span>Ticket URL</span>
          <input
            type="url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://app.clickup.com/t/86a1b2c3d"
            disabled={busy}
          />
        </label>
        <label className="field">
          <span>Reference ID (optional)</span>
          <input
            type="text"
            value={externalRef}
            onChange={(e) => setExternalRef(e.target.value)}
            placeholder="clickup:86a1b2c3d or owner/repo#42"
            disabled={busy}
          />
        </label>
        {error && (
          <p className="error-note" role="alert">
            {error}
          </p>
        )}
      </form>
    </Modal>
  );
}

/**
 * Persistent traceability strip rendered under the Case Header across all tabs: ClickUp / external
 * ticket link, GitHub repo, branch (tree + compare), pull requests with state, and commits.
 */
export function CaseTraceabilityBar({
  caseRecord,
  artifacts,
  mayEdit,
  onUpdated,
}: {
  caseRecord: Case;
  artifacts: CaseArtifact[];
  mayEdit: boolean;
  onUpdated: () => void;
}) {
  const [linkModalOpen, setLinkModalOpen] = useState(false);
  const [showAllCommits, setShowAllCommits] = useState(false);

  const tickets = artifacts.filter((a) => a.kind === 'ticket');
  const repos = artifacts.filter((a) => a.kind === 'repo');
  const branches = artifacts.filter((a) => a.kind === 'branch');
  const prs = artifacts.filter((a) => a.kind === 'pull_request');
  const commits = artifacts.filter((a) => a.kind === 'commit');
  const reviews = artifacts.filter((a) => a.kind === 'review');

  const visibleCommits = showAllCommits ? commits : commits.slice(0, 4);
  const hiddenCommits = commits.length - visibleCommits.length;
  const hasAny = tickets.length + repos.length + branches.length + prs.length + commits.length + reviews.length > 0;

  if (!hasAny && !mayEdit) return null;

  return (
    <div className="traceability-bar" aria-label="Case links and artifacts">
      {tickets.map((ticket) => {
        const provider = metaText(ticket, 'provider') ?? 'Ticket';
        return ticket.url ? (
          <a key={ticket.id} className="trace-chip trace-ticket" href={ticket.url} target="_blank" rel="noreferrer">
            <span className="trace-chip-kind">{provider}</span>
            <span>{ticket.label} ↗</span>
          </a>
        ) : (
          <span key={ticket.id} className="trace-chip trace-ticket">
            <span className="trace-chip-kind">{provider}</span>
            <code>{ticket.label}</code>
          </span>
        );
      })}

      {prs.map((pr) => {
        const state = metaText(pr, 'state') ?? 'open';
        const content = (
          <>
            <span className="trace-chip-kind">PR</span>
            <span>{pr.label}</span>
            <span className={`badge status pr-${state}`}>{state}</span>
            {pr.url && <span aria-hidden="true">↗</span>}
          </>
        );
        return pr.url ? (
          <a key={pr.id} className="trace-chip" href={pr.url} target="_blank" rel="noreferrer">
            {content}
          </a>
        ) : (
          <span key={pr.id} className="trace-chip">
            {content}
          </span>
        );
      })}

      {repos.length + branches.length + commits.length + reviews.length > 0 && (
        <details>
          <summary>Branches, commits and reviews</summary>
          <div className="row">
      {repos.map((repo) =>
        repo.url ? (
          <a key={repo.id} className="trace-chip" href={repo.url} target="_blank" rel="noreferrer">
            <span className="trace-chip-kind">Repo</span>
            <code>{repo.label}</code>
            <span aria-hidden="true">↗</span>
          </a>
        ) : (
          <span key={repo.id} className="trace-chip">
            <span className="trace-chip-kind">Repo</span>
            <code>{repo.label}</code>
          </span>
        ),
      )}

      {branches.map((branch) => {
        const compareUrl = metaText(branch, 'compareUrl');
        return (
          <span key={branch.id} className="trace-chip trace-branch">
            <span className="trace-chip-kind">Branch</span>
            {branch.url ? (
              <a href={branch.url} target="_blank" rel="noreferrer">
                <code>{branch.label}</code> ↗
              </a>
            ) : (
              <code>{branch.label}</code>
            )}
            {compareUrl && (
              <a className="trace-compare" href={compareUrl} target="_blank" rel="noreferrer">
                compare ↗
              </a>
            )}
          </span>
        );
      })}

      {visibleCommits.map((commit) => {
        const role = metaText(commit, 'role');
        const subject = metaText(commit, 'subject');
        const kindLabel = role === 'merge' ? 'Merge' : role === 'revert' ? 'Revert' : 'Commit';
        return commit.url ? (
          <a
            key={commit.id}
            className="trace-chip trace-commit"
            href={commit.url}
            target="_blank"
            rel="noreferrer"
            title={subject ?? commit.label}
          >
            <span className="trace-chip-kind">{kindLabel}</span>
            <code>{commit.label}</code>
            <span aria-hidden="true">↗</span>
          </a>
        ) : (
          <span key={commit.id} className="trace-chip trace-commit" title={subject ?? commit.label}>
            <span className="trace-chip-kind">{kindLabel}</span>
            <code>{commit.label}</code>
          </span>
        );
      })}

      {hiddenCommits > 0 && (
        <button type="button" className="trace-chip trace-action" onClick={() => setShowAllCommits(true)}>
          +{hiddenCommits} more {hiddenCommits === 1 ? 'commit' : 'commits'}
        </button>
      )}

      {reviews.slice(0, 2).map((review) =>
        review.url ? (
          <a key={review.id} className="trace-chip" href={review.url} target="_blank" rel="noreferrer">
            <span className="trace-chip-kind">Review</span>
            <span>{metaText(review, 'author') ?? review.label} ↗</span>
          </a>
        ) : null,
      )}

          </div>
        </details>
      )}

      {mayEdit && (
        <button
          type="button"
          className="trace-chip trace-action"
          onClick={() => setLinkModalOpen(true)}
        >
          {caseRecord.url || caseRecord.externalRef ? 'Edit ticket link' : '+ Link ticket'}
        </button>
      )}

      {linkModalOpen && (
        <LinkTicketModal
          open={linkModalOpen}
          caseRecord={caseRecord}
          onSaved={onUpdated}
          onClose={() => setLinkModalOpen(false)}
        />
      )}
    </div>
  );
}
