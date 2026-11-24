# 0013. GitHub connector and pull request tracking

Status: Accepted (implemented in phase 2, work package 5)
Date: 2026-11-24

## Context

The implementer, reviewer and release agents change code. Their external effects are `git.push`, `pr.open`, `pr.comment` and `pr.merge`. Two things must hold: agents never hold credentials for the repository (otherwise they could act past the gateway), and what a person approves must be what gets carried out. And the case needs to learn what happens to its pull requests afterwards, because the pipeline moves on when a pull request is merged or reviewed (ADR 0012).

## Decision

**Credentials stay with Trimtab.** One GitHub token (`TRIMTAB_GITHUB_TOKEN`), ideally a fine-grained token limited to the configured repositories (`TRIMTAB_GITHUB_REPOS`), is used by the connector only. The connector refuses repositories that aren't configured.

**Pushing a commit, not a branch.** Agents commit in a local clone that Trimtab owns: `<TRIMTAB_WORKSPACE_DIR>/<owner>/<name>` (the agent runner, ADR 0010, will give each run a worktree of it). `git.push` names the branch and the exact commit (`payload.commit`), so the approver approves a known state; commits made after the proposal aren't pushed. The connector runs `git push <url> <commit>:refs/heads/<branch>` with the token in a header passed through environment variables, never on the command line, in the URL or in the clone's configuration. It never force-pushes: a branch that moved elsewhere makes the push fail. A branch already at the commit counts as done (idempotent retry).

**Pull requests through the REST API**, with `fetch` and no client library:
- `pr.open` opens a draft unless `draft: false`, since the default policy rates it T1 on the grounds that a draft has no effect. If an open pull request for the same head and base exists, it is returned instead (idempotent). The body ends with a line naming the agent and the case.
- `pr.comment` ends with an invisible marker naming the action; a retry finds it and doesn't comment twice.
- `pr.merge` treats an already merged pull request as done.

**Tracking by polling.** Every pull request a `pr.open` created is stored with its case. A watcher in the server polls each open one (`TRIMTAB_GITHUB_POLL_SECONDS`) for its state, comments and reviews, and files new ones as events of the case: `merged`, `closed`, `comment`, `review`. Comments Trimtab posted itself are recognized by the marker (first skipped, now filed and marked; see below). Events are unique by their GitHub id, so polling twice stores nothing twice. Like mail, their text lives in the database and the audit log keeps author, kind and a hash. Agents read them with the `case_pull_requests` tool.

**Added in work package 8.** GitHub refuses to merge a draft, and `pr.open` opens drafts: approving `pr.merge` therefore marks the draft ready first (GraphQL's `markPullRequestReadyForReview`; the REST API can't), since the person approving the merge has decided it is ready. Comments Trimtab posts are now filed too, marked `fromTrimtab` and with the action that posted them, because other agents need to read them (the release agent reads the reviewer agent's review); a rule can react to them once the watcher has seen them (`pr.commented` with `fromTrimtab` and `agent`).

## Consequences

- Polling works behind any firewall, without exposing Trimtab to GitHub; the price is a delay of one interval and a few API calls per open pull request. Webhooks can replace the watcher later behind the same store.
- Tests run against a local bare repository and an in-process fake of the few GitHub endpoints used; the real API is exercised in the end-to-end run against the demo repository.
- A fine-grained token can't be narrowed to branches. Which branches an agent may push to stays the policy's job (`git.push: { branch: "agent/*" }`); branch protection on GitHub is the second line.
