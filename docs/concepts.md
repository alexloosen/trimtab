# Concepts

Trimtab orchestrates AI agents across the systems a delivery process runs through: email with customers, the ticket system, the repository, build and release. At the same time it governs what these agents may do, and proves it.

The core idea: **orchestration and governance are the same product.** Wiring agents together is becoming a commodity. What organizations need before they let agents act is control and evidence: who allowed what, under which rule, and what happens when it goes wrong.

The name comes from the trim tab, the small flap on a rudder that keeps a large ship or aircraft stable and on course. It doesn't drive anything; it steers a lot of mass with very little surface.

## Principles

1. **Human over the loop, not a rubber stamp.** Humans don't approve every action. They define what agents may do, set the risk limits and build the monitoring. Only what is rare and critical gets escalated. Approving 500 actions an hour is worse than no approval at all, because it fakes a safety that isn't there.
2. **Accountability doesn't disappear, it moves.** For every action you can answer who set the rule it ran under.
3. **Guard against AI-specific failure modes.** A human makes a mistake once. An agent with a wrong pattern makes it a thousand times, in parallel, within minutes. The building blocks are therefore: limited blast radius, reversibility, rate limits and anomaly detection.
4. **Agents never act directly.** Every external effect goes through the action gateway. Agents get no network access, no secrets and no direct API access.

## Core concepts

| Concept | Meaning |
|---|---|
| **Agent** | A role with an identity, e.g. `intake`, `planner`, `implementer`. It has a runtime and model (Claude, a ChatGPT model through Codex CLI, or Gemini), tools, permissions and a budget. |
| **Capability** | An allowed action type, scoped to resources, e.g. `mail.send` only to the sender of an open case, or `git.push` only to `agent/*`. |
| **Budget** | Limits per agent or pipeline: tokens/cost, actions per hour, external messages per day, concurrent runs. |
| **Action** | Every external effect is an action with type, target, payload, reason, trigger and **compensation**. The compensation undoes the action where that is possible. |
| **Risk tier** | Computed per action, see below. It decides: execute automatically, queue for a human, or reject. |
| **Policy** | A declarative rule, versioned as YAML, with an author and an approval. The policy version is recorded with every action, which shows where accountability moved to. |
| **Pipeline** | A state machine over cases, e.g. "customer request → release". State lives in the database and survives any restart. There are no waiting processes. |
| **Case** | One request or ticket, which can span several workflow executions. Its actions, artifacts, runs and approvals stay together. |
| **Decision readiness** | A queued action can still depend on automated review or another approver. [Inbox](reference.md#decision-readiness) shows decisions ready for you. The case shows what is waiting and why. |
| **External run** | An attempt reported by an external workflow. Its credential identifies the reporter, who can name an agent and stage, report measurements or explain a skip. Observations cannot approve work or supply verification evidence. [Separate proposals and checks](reference.md#external-run-reports) can identify the attempt that produced them. |
| **Step coverage** | Evidence from the latest run linked to a [selected n8n node](workers.md#discover-existing-steps). A tested connection starts unverified. A report shows observation, a grant shows control over starts and real execution of the matching policy action shows enforcement for that write. Other paths remain outside that evidence. |
| **Contact lost** | A running workflow missed the expected confirmations. Its last stage remains visible and the outcome is unknown. A declared wait can stay open through a long approval. Check the [source execution](reference.md#case-activity) before starting more work. |
| **Console offline** | The browser cannot confirm the server's current state. Reconnecting refreshes the screen. Work may have continued while the browser was offline. |
| **Workflow connection** | A verified reporting agent, a business key and a selection of public input fields. Observe groups runs into cases. [Adding approval](shared-setup.md#add-a-governed-test-step) puts only the selected write under policy. |
| **Test ledger** | One authenticated entry per executing guided action. A receipt proves this test effect. No payment or external finance operation takes place. |
| **Step claim** | A [reservation](reference.md#external-step-claims) for one external attempt to start a step on a case. Polls share a request revision until the source deliberately advances it. The claim grants no action approval. A merged implementation can still have a failed deployment. |
| **Ticket selection** | A scheduler can [ask which ticket to try first](reference.md#select-a-ticket-before-claiming) so a held ticket leaves other work available. Only a subsequent step claim can authorize the start. Reported queue rules describe the last selection. Current labels live at the source. |
| **Audit log** | Append-only and hash-chained (each entry contains the previous entry's hash), so it is tamper-evident. It records who did what, why, under which policy. |
| **Incident** | A failure detected by a rule or a human. It goes through contain, fix, postmortem and policy adjustment. |

## Project access

A tenant can share its policy, audit chain and administrators across several projects. In a [restricted tenant](pilot-runbook.md#authority), each new project case belongs to one repository for its lifetime. Actions, runs and evidence inherit the case's repository. An agent credential belongs to one project. A person's role in each project can only grant permissions within their current account role.

The deployment owner can require two people to approve particular operations, even when policy normally permits them automatically. The first approval records a vote and leaves the proposal waiting. A second eligible person must approve the same revision before it can run. An edit clears the vote. Policy changes always require an independent administrator in a restricted tenant.

## Case content and audit evidence

**Open** and **Closed** describe the request. An open request may have no running work, or two workers may be active at once. The steps beside the case title show current activity. A linked ticket has its own status and confirmation time. A review tag alone leaves its status unknown.

For an [answered feature request](reference.md#answered-feature-requests), the worker can explain an existing feature and flag the answer for closure. Closing the ticket is a separate policy decision. A confirmed terminal read lets Trimtab close the case. Reopening preserves the previous decision and begins a new revision.

The overview answers two questions. **Current activity** shows the latest evidence for each open attempt. **Work history** shows the order of agent stages, decisions and outcomes. An authenticated reporter may name an agent and a runtime. That name is reported context. A signed-in person's votes, notes and reviews appear under **My decisions**. Use **Audit Timeline** to inspect individual reports and policy evaluations.

A managed run has a Trimtab controller. An external workflow owns its own process. A worker that asks Trimtab for a [step claim](reference.md#external-step-claims) can be held before a future start. A hold stays with that case and step across request revisions. It leaves the source ticket and decisions on pending actions alone.

[Independent workers](workers.md) can share one ticket reference while keeping separate authenticated identities and execution histories. A repeated claim never authorizes another start. A repeated keyed proposal on the same attempt returns the original action ID and current status. Any later reviewer changes stay intact. A destination still needs its own protection against duplicate delivery.

Some workers also accept [commands](reference.md#worker-commands) for a specific attempt. A person requests a stop, policy decides whether delivery is authorized, and the worker acknowledges and confirms separately. The worker can finish its current call before reaching a checkpoint. Only a confirmation establishes that the worker reported a stop. A missing reply leaves the outcome unknown. A hold remains useful even when the worker is unreachable.

The case is where reviewers read messages, proposed changes and outcomes. The audit history records who acted, when, under which policy and which content they reviewed. A content hash lets someone check a known copy against that history. It cannot reconstruct an intermediate edit. Existing historical events retain their original format.

A project restriction also limits what can be stored or streamed. Recognized sensitive values are filtered from narrative text. Unsafe executable input is blocked. See [what is shared with each recipient](data-handling.md) before connecting a model or service.

## Risk-tiered approvals

An approver signs in to one tenant. For a company trial, a trusted gateway verifies MFA and Trimtab applies the mapped user's current permissions. Decisions stay in the console. Where chat decisions are enabled, a person [verifies ownership](reference.md#chat-ownership) with a signed chat reply and a separate confirmation in the same browser session. Removing the link or disabling the account stops future chat decisions.

Every action is rated on five axes. The highest axis determines the tier; a policy can raise or lower it.

- **Reversibility:** can the action be undone automatically, so that things are as before? A branch push yes. A sent email or a merge no: they can only be answered, with a retraction or a revert commit, and stay visible.
- **Blast radius:** does it affect one case, one repository or all customers?
- **External visibility:** is it internal, visible to the customer, or public?
- **Data sensitivity:** are personal data, health data or credentials involved?
- **Cost:** how much money or compute does it cost?

| Tier | Handling | Examples |
|---|---|---|
| **T0** Read | runs immediately, logged | read repository, read mail, read ticket |
| **T1** Internal, reversible | runs immediately, compensation registered | push a branch, comment on a ticket, open a draft PR |
| **T2** Externally visible or hard to undo | queued. A human approves, or the policy lets it through automatically once it has a track record | follow-up email to the customer, merge a PR, staging deploy |
| **T3** Critical | approval required, possibly four-eyes | production release, deleting data, spending money, changing a policy |

**Trust ramp:** for an action kind that was approved N times without correction, Trimtab proposes a downgrade, e.g. "this agent's follow-up questions to existing customers run automatically from now on". A human accepts the downgrade, and it is logged as a policy change. That keeps the human above the process without turning them into a rubber stamp.

**Against mass failures:** rate limits per action type. On anomalies, a circuit breaker automatically pauses an agent or an entire pipeline and opens an incident. Anomalies are, for example, a burst of identical actions, rising rejection rates or an unusual cost profile.

## Reference pipeline: customer request → feature

The first pipeline Trimtab is built against, and the one that shows all concepts at work.

| # | Step | Agent / actor | Actions (tier) |
|---|---|---|---|
| 1 | Mail arrives | `mail` connector | open case (T0) |
| 2 | Structure the request: wish, context, urgency, open points | `intake` | create ticket (T1) |
| 3 | Clarify: ask the customer until the requirement is testable | `clarifier` | mail to customer (**T2**, later downgraded via trust ramp) |
| 4 | Specification with acceptance criteria | `planner` | spec on the ticket (T1) |
| 5 | Approve scope and cost | human | approval (T2) |
| 6 | Implement in its own worktree | `implementer` | branch push, draft PR (T1) |
| 7 | Build and tests | runner | check result (T0) |
| 8 | Independent review against the acceptance criteria | `reviewer` | PR comment (T1) |
| 9 | Merge and staging deploy | human / `release` | merge (T2), deploy (T2) |
| 10 | Customer acceptance: preview link and questions | `clarifier` | mail to customer (T2) |
| 11 | Production release | human | release (**T3**) |
| 12 | Report back to the customer, close the case | `intake` | mail (T2), close ticket (T1) |

Every step writes to the audit log. At the end, the case shows on one page who decided what, under which policy.

## What a review covers

When the installation requires [isolated jobs](pilot-runbook.md#isolated-jobs), a queued reviewer carries the PR number and commit that caused the review. If the branch moves before checkout, the run stops. A new review must cover the new head. The reviewer can inspect code and submit a verdict without receiving a GitHub credential.

A coding job may end while its proposed push waits for a decision. Trimtab keeps a verified copy of the proposed commit in its local repository. The disposable checkout disappears. Approval still applies to that exact SHA even if someone changes another working copy.

A decision belongs to the revision shown to the reviewer. Editing a queued plan creates a new revision. Previous decisions, links and automated reviews cannot authorize it. A merge also names the repository, PR, base and reviewed head commit. Check the current head and independent evidence again when authorizing the merge. A comment records feedback without granting formal approval.

## What counts as delivered

A simulated action records what would have happened in the Outbox. A required unavailable connector leaves the action waiting. A real action can fail locally after the provider accepted it. Trimtab checks for a receipt using the original action ID. If the result is still uncertain, open **Actions & Undo** and [verify the provider outcome](shared-setup.md#check-an-uncertain-action). Recording what happened preserves the failed attempt. A replacement needs its own proposal and policy decision.

Approval notices, pull request notices and artifact indexing can fail independently. Trimtab retries those jobs on their own. A late or duplicate notification never grants permission to repeat a delivered action.

For a separate release project, a merge leaves the case awaiting CI evidence. The same artifact must pass testing, deployment and verification before delivery. A deployment rollback restores a previous build. Reverting source code is a separate action. [Release contract](reference.md#release-evidence).

With [Docker staging](pilot-runbook.md#docker-staging), a person can approve switching from the recorded healthy image to the exact image tested by CI. The switch can succeed even if the new version fails its health check. That failure blocks delivery and the case identifies the previous image. A separate approval and a linked incident let the operator restore it. The restored image and probe result remain visible alongside the failed release.
