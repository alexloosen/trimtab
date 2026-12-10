import type { PullRequestWithEvents } from '@trimtab/core';
import { PullRequestInspector } from './PullRequestInspector.tsx';

/** A case's pull requests with live diffs, CI checks, review history, and inline review actions. */
export function PullRequests({ pullRequests }: { pullRequests: PullRequestWithEvents[] }) {
  return (
    <div className="stack">
      {pullRequests.map((pull) => (
        <PullRequestInspector key={pull.id} pull={pull} />
      ))}
    </div>
  );
}
