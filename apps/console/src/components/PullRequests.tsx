import type { PullRequestEventKind, PullRequestWithEvents } from '@trimtab/core';
import { Time } from './values.tsx';

const KIND_LABELS: Record<PullRequestEventKind, string> = {
  comment: 'Comment',
  review: 'Review',
  merged: 'Merged',
  closed: 'Closed',
};

/** A case's pull requests and what happened to them on GitHub, as the watcher found it (ADR 0013). */
export function PullRequests({ pullRequests }: { pullRequests: PullRequestWithEvents[] }) {
  return (
    <div className="stack">
      {pullRequests.map((pull) => (
        <article key={pull.id} className="card message">
          <header className="message-head">
            <span className={`badge status pr-${pull.state}`}>{pull.state}</span>
            <a href={pull.url} target="_blank" rel="noreferrer">
              <strong>
                {pull.repo}#{pull.number}
              </strong>
            </a>
            <span className="muted small">
              <code>{pull.head}</code> → <code>{pull.base}</code>
            </span>
            <span className="spacer" />
            <span className="muted small">
              opened <Time iso={pull.createdAt} />
            </span>
          </header>
          {pull.events.length === 0 && <p className="muted small">No comments or reviews yet.</p>}
          {pull.events.length > 0 && (
            <ol className="pr-events">
              {pull.events.map((event) => (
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
        </article>
      ))}
    </div>
  );
}
