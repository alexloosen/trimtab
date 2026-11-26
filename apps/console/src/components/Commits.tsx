import { shortSha, type CommitRef } from '@trimtab/core/domain';
import { Time } from './values.tsx';

/**
 * The commits one step put into a repository (ADR 0027), each linked to GitHub where it has a web
 * address, with when it was committed: the timeline shows when Trimtab pushed, this when the agent
 * made the change.
 */
export function Commits({ commits }: { commits: CommitRef[] }) {
  if (commits.length === 0) return null;
  return (
    <ul className="commits">
      {commits.map((commit) => (
        <li key={`${commit.repo}@${commit.sha}`}>
          {commit.url ? (
            <a href={commit.url} target="_blank" rel="noreferrer" title={`${commit.repo}@${commit.sha}`}>
              <code>{shortSha(commit.sha)}</code>
            </a>
          ) : (
            <code title={`${commit.repo}@${commit.sha}`}>{shortSha(commit.sha)}</code>
          )}{' '}
          <span className="commit-subject">{commit.subject || <span className="muted">(no message)</span>}</span>
          {(commit.author || commit.committedAt) && (
            <span className="commit-meta muted small">
              {commit.author}
              {commit.author && commit.committedAt && ' · '}
              {commit.committedAt && (
                <>
                  committed <Time iso={commit.committedAt} />
                </>
              )}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}
