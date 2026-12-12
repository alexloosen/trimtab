import type { GithubCheckRun, GithubReview } from '@trimtab/connectors';

export interface MergeProtection {
  checks: Record<string, number>;
  reviewers: string[];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Installation-owned. A missing integration must never silently remove protection. */
export function parseMergeProtection(raw: string | undefined): Map<string, MergeProtection> {
  const policies = new Map<string, MergeProtection>();
  if (raw === undefined) return policies;
  const invalid = new Error('TRIMTAB_PROTECTED_MERGES must map owner/name to required check names with GitHub App IDs and independent reviewer logins.');
  let entries: unknown;
  try {
    entries = JSON.parse(raw);
  } catch {
    throw invalid;
  }
  if (!record(entries)) throw invalid;
  for (const [repo, value] of Object.entries(entries)) {
    const key = repo.toLowerCase();
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || policies.has(key) || !record(value) ||
        !record(value.checks) || !Object.keys(value.checks).length || !Array.isArray(value.reviewers) ||
        !value.reviewers.length || !value.reviewers.every(login => typeof login === 'string' && /^[a-z0-9-]+$/i.test(login))) throw invalid;
    const checks: Record<string, number> = Object.create(null);
    for (const [name, id] of Object.entries(value.checks)) {
      if (!name.trim() || typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) throw invalid;
      checks[name] = id;
    }
    policies.set(key, { checks, reviewers: value.reviewers.map((login: string) => login.toLowerCase()) });
  }
  return policies;
}

/** Agent verification reports are informative. Only GitHub can supply this evidence. */
export function mergeBlocker(
  protection: MergeProtection,
  head: string,
  author: string | undefined,
  runs: GithubCheckRun[],
  reviews: GithubReview[],
): string | null {
  for (const [name, app] of Object.entries(protection.checks)) {
    const matching = runs.filter(run => run.name === name && run.app?.id === app);
    if (!matching.length || matching.some(run => run.head_sha !== head || run.status !== 'completed' || run.conclusion !== 'success')) {
      return `A passing trusted check “${name}” from GitHub App ${app} is required for this commit.`;
    }
  }
  const decisions = new Map<string, GithubReview>();
  for (const review of reviews) {
    if (!review.submitted_at || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;
    const login = review.user?.login.toLowerCase();
    if (!login) return 'Cannot verify the identity of a GitHub reviewer.';
    // GitHub returns reviews in chronological order. A comment never cancels a decision.
    decisions.set(login, review);
  }
  if ([...decisions.values()].some(review => review.state === 'CHANGES_REQUESTED')) {
    return 'A GitHub reviewer requested changes. Resolve them and request a fresh review.';
  }
  const approved = author && protection.reviewers.some(login => {
    const review = decisions.get(login);
    return login !== author.toLowerCase() && review?.state === 'APPROVED' && review.commit_id === head;
  });
  return approved ? null : 'An independent review approving this commit on GitHub is required.';
}
