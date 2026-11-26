import type { JsonObject, JsonValue } from './canonical-json.ts';

/**
 * A commit an action put into a repository (ADR 0027): pushed by `git.push`, created by a merge or by
 * reverting one, or reported by an n8n workflow. Recorded in the action's result, so the timeline can
 * link each step to the commits it made.
 */
export interface CommitRef {
  /** `owner/name`. */
  repo: string;
  /** The full SHA. */
  sha: string;
  /** The first line of the commit message. */
  subject: string;
  author: string | null;
  /** When it was committed, ISO 8601; null if the connector didn't learn it. */
  committedAt: string | null;
  /** The commit on GitHub; null where the repository has no web address (tests, local remotes). */
  url: string | null;
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const REPO = /^[\w.-]+\/[\w.-]+$/;

function commitOf(value: JsonValue, fallbackRepo: string | null): CommitRef | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const { sha, subject, author, committedAt, url } = value;
  const repo = typeof value.repo === 'string' ? value.repo : fallbackRepo;
  if (typeof sha !== 'string' || !SHA.test(sha) || typeof repo !== 'string' || !REPO.test(repo)) return null;
  return {
    repo,
    sha,
    subject: typeof subject === 'string' ? subject : '',
    author: typeof author === 'string' ? author : null,
    committedAt: typeof committedAt === 'string' && !Number.isNaN(Date.parse(committedAt)) ? committedAt : null,
    // Only web addresses: a result is shown as a link, and n8n workflows write their own results.
    url: typeof url === 'string' && /^https?:\/\//.test(url) ? url : null,
  };
}

/**
 * The commits an action's result names in `commits`, newest first as recorded. Entries that aren't
 * commits are left out rather than failing: results of n8n workflows are written by other people.
 */
export function commitsIn(result: JsonObject | null | undefined): CommitRef[] {
  const list = result?.commits;
  if (!Array.isArray(list)) return [];
  const repo = typeof result?.repo === 'string' ? result.repo : null;
  return list.map((item) => commitOf(item, repo)).filter((commit) => commit !== null);
}

/** `abc1234`: how a commit is named to people. */
export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}
