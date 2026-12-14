# 0055. Pin isolated reviews and import the proposed commit

Accepted, 2026-12-14. Extends [0036](0036-containerized-agent-sandbox.md), [0040](0040-reviewed-merge-targets.md) and [0042](0042-pilot-boundaries.md).

## Context

A disposable checkout must disappear when a job ends. An approval can arrive later. Sharing the working copy's Git metadata would give the job write access to the repository used by the executor. Reviewing the default branch or the latest PR on a case can also produce a verdict about code the agent never saw.

## Decision

Persist mandatory isolation on each job. A change to this deployment requirement across a restart stops queued work that no longer matches. The installation selects a locally available image by digest and an internal Docker bridge. The runtime talks to the MCP gateway with a short-lived case token and uses a separate model proxy. Only the operator can grant proxy egress. Readiness inspects Docker metadata and launch repeats the network check.

Carry the repository, PR number, base and head commit from a PR event into the queued run. A manual run can select an open PR on that case. Resolve the remote PR ref into a unique temporary ref and check its SHA before copying a single revision into an independent repository. Never run host Git inside a workspace after giving it to a job.

For `git.push` the server asks Git **inside the running container** for a version 2 bundle from the assigned base to `HEAD`. A temporary bare repository checks the header, objects, exact tip and linear ancestry. Import only the validated tip into `refs/trimtab/isolated/<sha>` in the server copy. The usual policy, decision and connector path controls the remote push. A reviewer can propose a verdict only for the checked-out revision. An isolated push, draft PR or review must be replaced with a fresh proposal to change its target or content.

## Consequences

- The first implementation accepts SHA-1 repositories, one parent per new commit, at most 100 commits and a bundle up to 16 MiB. A failed transfer stops the proposal. Accepted objects survive checkout cleanup, including proposals later denied. Protect the server copy and account for these refs in retention and capacity planning.
- Deployment operators own the image, wrapper, proxy configuration, Docker host and network filtering. Membership inspection cannot attest a proxy's behavior, provider credentials or retention. The [local rehearsal](../pilot-runbook.md#isolated-jobs) uses a synthetic runtime and model with a real MCP handler. A real provider needs separate approval and validation.
