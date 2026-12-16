# Trimtab development plan

[Roadmap](roadmap.md) · [Workflow cockpit](#phase-17--live-workflow-cockpit-and-no-code-n8n-setup) · [Policy](#phase-11--policy-management) · [Everyday work](#phase-12--everyday-work) · [Merges](#phase-13--merge-integrity) · [Setup](#phase-14--setup-and-operations) · [Pilot](#phase-15--company-pilot) · [Delivery](#phase-16--delivery-and-scale)

**Use [Next up](roadmap.md#next-up) for development order.** The original numbers below keep requirements, code and evidence easy to cross-reference. An unchecked item can be waiting for human acceptance even when its implementation has shipped. Phase 17 is complete, including 17.2a and both milestones. Keep it closed during the [separate-machine round trip](roadmap.md#after-the-roadmap).

| What the open checks mean | Items |
| --- | --- |
| Provider qualification | 15.2 and 16.2 have [identity](roadmap.md#approval-identity) and [staging](roadmap.md#staging-recovery) engineering evidence. The open checks below them require the authorized site and its providers. |
| Operator or participant walkthrough | 11.6, 12.2, 13.4, 14.2 and 14.6 have [automated coverage](roadmap.md#evidence--2026-12-12). Verify the complete journeys during [later validation](roadmap.md#after-the-roadmap). Include the second-operator recovery check under 15.6. |
| Internal exercise and authorized company trial | 15.7 includes the remaining Phase 7 exercise. Wait for actual use before checking it off. |

**Rollout limit.** Keep final merges in GitHub and production deployments in existing CI/CD throughout the pilot. Use synthetic cases and isolated test integrations for development. A completed UI package never grants additional authority to an agent or a person. Keep current personal installations usable. Apply stricter company requirements through an explicit deployment configuration and document any necessary migration.

**External dependencies.** The identity provider, repository rules and deployment system depend on the pilot environment. Use test fixtures until those choices are known. Where an external trial is part of a phase's acceptance criteria, record the missing evidence, leave its checkbox open and continue independent engineering work. Never count a simulated exercise as a live pilot.

## How to judge the redesign

Trimtab can keep the detailed record. A person opening a screen should see what needs attention, what will happen next and what they can do. At baseline the policy view rendered seven policy sections underneath the editor. The agent page had a second change flow. An incident follow-up opened the entire editor. Moving all three behind a different menu would leave the underlying work just as difficult.

Use these rules across the console.

- **Lead with the task.** Use verbs and concrete objects such as “Review the export plan”. Put technical identifiers, hashes and raw payloads in accessible details with copy links.
- **Give each task one home.** Other pages link to the same focused view and supply context. Back returns to the original case, list selection, filters and position. Preserve existing hash links and browser history.
- **Keep consequences visible.** Show the affected target, real or simulated effect, irreversible changes, stale or missing evidence, who must approve, active holds and failures before someone acts. Never rely on color or hover alone.
- **Keep experts fast.** Retain direct links, shortcuts, ordered rules, source editing, diffs and audit exports. Use one permission model across guided and advanced editing. Changing the presentation must never change policy semantics.
- **Test with people.** Record the following tasks before 11.1 and repeat after the relevant phase. Use the same synthetic fixtures, record completion, time, wrong turns and explanation of the result. Browser tests cover the mechanics. Record human observations separately and mark them pending until someone actually participates.

| Task | Proposed success criterion |
| --- | --- |
| Explain whether the implementer may push to a named branch | Correct outcome and reason in 30 seconds from Policy |
| Require review for one agent's outgoing mail | Reach a correct draft and name who is affected in two minutes without YAML |
| Explain why a case is waiting and who acts next | Correct answer in 30 seconds from Home |
| Find failed checks and request changes on the right PR | One decision view, no hunting through the audit log |
| Connect a test repository and discover what is simulated | Identify the missing dependency and next step without documentation |
| Pause work and investigate an incident | Find the stop control from any view and explain the scope before confirming |
| Identify who is working on a case after an earlier agent stopped | Name the current agent, stage and last confirmation in ten seconds from the case header, without opening history |
| Decide whether to retry after a merge | Explain why a later poll skipped implementation and identify any outstanding delivery failure without restarting the agent |
| Connect an existing n8n workflow from a second machine | See a test run on both machines and explain which steps require approval without writing code |

For a pilot, aim for four of five first-time participants to finish each applicable task without coaching. A mistaken live action, wrong target or misunderstood approval blocks rollout regardless of speed. These are proposed targets. No user study has been run.

## Phase 11 – Policy management

**First usable release after 11.1.** A reader can inspect one topic at a time. **Second milestone after 11.6.** A person can answer a policy question, change one setting, review its effect and return to the original task.

### Example of the proposed experience

On opening Policy, show the active version, who approves changes, any exceptional operating mode and three starting points.

| Starting point | First interaction | Result |
| --- | --- | --- |
| Check a permission | Choose an agent, an action and a target | A plain-language answer, the decisive condition and an optional full explanation |
| Change a policy | Choose permissions, approval rules, limits or safeguards | One focused task with the existing value and a preview of the new one |
| Review changes | Choose a pending proposal or a past version | Who changed what, which actions are affected and the permitted next step |

For example, choose **Implementer → Push branch → agent/export**. With the shipped policy and sufficient budget, the answer should explain that the branch matches `agent/*` and the push normally runs automatically. Changing the branch to `main` should explain the missing permission. The result should distinguish policy eligibility from current ability to run. No GitHub operation is performed.

For a change, select **Clarifier → Send email → Require approval**. If the current rule already requires approval, say so and offer no redundant change. With a fixture that currently allows it, show “Clarifier's outgoing mail will wait for approval. Intake is unchanged.” Show which earlier rule takes precedence if that statement cannot be guaranteed. Let the user inspect the exact diff before submitting.

- [x] **11.1 Separate reading a policy from editing it.** Capture the baseline task paths and browser fixtures first. In `PolicyView` and `lib/router.ts`, replace the continuous stack with an overview and one selected topic. Opening the existing editor replaces the reader. Give history, restore and raw source their own destinations. Keep active Shadow Mode and missing grants visible. Until 11.2, link to actual permissions instead of promising an evaluated answer.
  - **Pass** — A fixture with 100 rules opens without a wall of rules or forms. Only one reader or editor is mounted. Existing `#/policy?edit=capabilities&agent=implementer` links, Back, cancel, read-only access and restore still work.

- [x] **11.2 Answer “Can this agent do this?”** Add a guarded read-only service using the existing catalog, validation and policy evaluator. Ask only for relevant target fields. Explain capability scope, the first matching rule, approval outcome and applicable limits. Distinguish missing inputs, live holds, simulated connectors and guardrails that require payload inspection. Reuse it from Agents and the action catalog.
  - **Pass** — Compare the two branch examples, missing evidence, a paused agent and a custom action with the real evaluator. The check creates no proposal, spends no budget, changes no state and calls no connector. Unknown facts never become a green light.

- [x] **11.3 Share one policy draft and submission flow.** Extract draft handling, validation, version checks and unsaved-change protection from `PolicyEditor`. Reuse it in `AgentView`, incident follow-ups and restoration. Carry the originating agent, incident or version and return location. Preserve the incident-specific proposal path. Keep drafts in memory and clear them on logout or tenant change.
  - **Pass** — The same edit from Agents and Policy yields the same diff. Back warns on unsaved work. A concurrent activation requires comparison against the new base. Incident follow-ups remain proposal-only. No edit silently changes the active version.

- [x] **11.4 Edit one permission or approval rule.** Use a searchable list of agents and action names. Separate “May propose” from “Requires approval”. Open one rule at a time with target, path and evidence conditions on demand. Show rule order, affected agents, broader matches and earlier rules that win. Keep tier defaults, fallback, reordering and YAML in advanced editing.
  - **Pass** — Complete the mail example without YAML, including the no-change case. Preserve unrelated grants, comments and rule order. A broad wildcard cannot be silently replaced by a narrower grant. Verify policy self-protection and invalid YAML recovery.

- [x] **11.5 Separate limits and safeguards.** Split rate limits, model spend, automatic pauses, earned trust and payload scanning into focused editors. Each shows scope, threshold, period, consequence and current value in words. Keep the existing policy codec as the common source. Preserve unsupported fields or disable visual saving with an explanation.
  - **Pass** — Change a daily model budget without touching action counts or breakers. Explain what happens on the next repeated action. Round-trip a custom guardrail, trust rule and unrelated YAML comments through visual editing.

- [ ] **11.6 Review impact before submission.** In `PolicyService.simulate` and the proposal screen, reuse live evaluation inputs where available. Record minimal redacted decision facts for future replay. Report missing historical context separately from unchanged outcomes. Invalidate outdated previews on edit. Lead with newly allowed, blocked and approval-required actions. Show affected examples, exact diff and reason on demand. Label replay as read-only and Shadow Mode as live. Show the authorized submission action and explain direct activation when available.
  - **Pass** — Use fixtures for changed paths, missing checks, exhausted budgets and redacted payloads. Incomplete replay is explicit. No simulation writes business state. Demo a solo activation, team proposal, independent review and restore. Repeat the two policy usability tasks.

## Phase 12 – Everyday work

- [x] **12.1 Simplify navigation and Home.** In `Shell`, `App`, `CockpitView` and the router, lead with Home, Inbox and Cases. Group Agents, Policy and Settings under configuration. Put Incidents, Outbox, Audit and Reports under operations, with Users under administration. Keep open incidents, tenant identity and emergency controls reachable globally. Home starts with the next decision or a new case and a short list of blocked work. Move healthy diagnostics, spend and trends into details.
  - **Pass** — From a bookmarked case an authorized operator can halt work without opening navigation. An empty tenant gets setup guidance. A busy tenant sees actionable items once. Each role reaches all permitted destinations on desktop and phone.

- [ ] **12.2 Make each case explain its current state.** In `CasesView`, `CaseView`, `CaseTraceabilityBar` and `Conversation`, make creating or linking a case one flow. Show stage, next person or agent, blocker and next action first. Keep the relevant PR or ticket visible. Move other references, full conversation, commits and historical decisions to named details. Separate destructive actions from routine work.
  - **Pass** — With waiting, running, failed, paused and finished cases, users can explain the next step from the list or first screen. Reopening an existing ticket reuses its case. Returning preserves the list filter.

- [x] **12.3 Bind plan reviews and decisions to revisions.** Add a revision to queued actions, review references and decision requests. Verify it inside the locked decision transaction. On material amendment, invalidate old decisions and notifications across console, mail and chat and trigger fresh plan review. Query by plan and revision instead of scanning the first 500 actions. Make old links require refresh when their revision is unknown.
  - **Pass** — Start with a failing Postgres test. Amend a reviewed plan in another session. Old decisions fail, a new review is requested exactly once and the previous record remains readable, including on a case with over 500 actions.

- [x] **12.4 Give decisions one consistent view.** Share `ActionCard`, `AmendForm`, `SchemaFields` and `PolicyDiff` across Inbox and Cases. Present the proposed effect, target, reason, material changes, required evidence and blocking conditions before action buttons. Keep full content available. Show ready decisions in Inbox and review waits on their cases. Preserve keyboard navigation and selection by ID during refresh.
  - **Pass** — Review mail, a plan, a policy change and a custom action. An incoming item never moves approval to a different target. A phone opens one decision with a clear way back. Read-only and self-approval restrictions are explained.

- [x] **12.5 Make progress and recovery understandable.** In `AgentRuns`, `CasePipelineSection`, `Timeline` and `UndoSection`, show current activity, last useful result and next step. Expand live output and individual events on request. Preview rollback in order with separate restored, compensated and manual outcomes. Show what restarting cancels or skips.
  - **Pass** — Find a stopped run, inspect its failure and preview recovery without executing it. A retraction cannot be mistaken for unsending mail. Returning from a run preserves the case context.

## Phase 13 – Merge integrity

- [x] **13.1 Preserve the exact PR from review to proposal.** Carry repository, PR number, base and reviewed head from the audit event through the persisted pipeline trigger. Replace newest-open-PR selection and capped action scans with an exact lookup and idempotent proposal key. Resolve old triggers from their recorded event or require intervention.
  - **Pass** — On a case with PRs A and B, reviewing A queues only A. Replaying a trigger produces no duplicate. A missing, closed or ambiguous PR produces an explicit reason.

- [x] **13.2 Pin approval and execution to the same commit.** Keep observed and reviewed heads separate in the PR store. Bind merge actions to the reviewed SHA and base. Recheck before approval and execution, pass the expected SHA to GitHub and require fresh review after a change. Treat legacy unpinned requests as needing review.
  - **Pass** — A late review never resets the observed head. A new push before approval or between approval and execution cannot merge. A GitHub conflict leaves a clear next step and audited outcome.

- [x] **13.3 Require independent evidence for protected merges.** In `PullRequestService`, `VerificationService` and the connector, separate agent reports from trusted GitHub checks and accepted independent reviews. Add an explicit protected-repository configuration. Enforce it at execution as well as approval. Keep GitHub protection in force. A comment fallback cannot count as a formal review.
  - **Pass** — Missing, failed, stale, pending, untrusted or SHA-less evidence, a requested change and an untracked PR all block protected merging. Test every decision channel and policy auto-approval. Only the exact passing revision proceeds in an isolated test.

- [ ] **13.4 Put the decision in the PR inspector.** Combine `PullRequests`, `PullRequestInspector`, `VerificationEvidence` and commit links into a summary of the exact revision, changed scope versus approved plan, independent checks, reviewer findings and blockers. Open failed checks first. Load patches, screenshots and logs on demand. Distinguish comment, request changes, approve review and authorize merge.
  - **Pass** — A reviewer finds the failed check, requests a change and sees the new revision invalidate the previous verdict. A comment-only GitHub response is labeled correctly. Repeat the PR usability task.

## Phase 14 – Setup and operations

- [x] **14.1 Guide first use.** Connect `LoginView`, first-admin setup, tenant selection and Settings Overview. Offer a simulated walkthrough or a project checklist for repository, runtime, agent, policy and first test case. Show only missing steps for the selected goal. Explain required access and link to the right administrator task.
  - **Pass** — A new administrator reaches a simulated decision without real credentials. A returning user resumes the right tenant and task. An auditor sees no unusable setup commands.

- [ ] **14.2 Make agent setup coherent.** In Agents, separate managed roles from external clients. Walk through purpose, instructions, workspace, runtime and effective permissions. Reuse the policy flow, model picker, assignments and one-time secret notice. Summarize readiness before starting a run. Keep pricing, raw Markdown, track record, bulk changes and role improvements available separately.
  - **Pass** — Create a managed role, resolve a missing grant, review an improvement and register an external agent. Confirm token rotation shows the value once and previous access stops. Bulk model changes show their full scope.

- [x] **14.3 Make real and simulated execution unambiguous.** Connect Settings Integrations, AI Runtimes, Action Catalog and Outbox to one source of connector status. Separate configured, tested, simulated and unavailable. Add a strict deployment setting for required real effects. Record execution mode and keep simulated completions from satisfying real delivery triggers. Preserve internal plan actions and intentional demo workflows.
  - **Pass** — Removing a required test connector visibly pauses affected work. No success notice or release step follows. An intentional simulation is visibly simulated in the case, outbox and audit trail. Test connection and save remain separate actions.

- [x] **14.4 Explain automation in the order it runs.** In Pipeline and Context Packs, show “When this happens, if these conditions match, do this”. Select events and valid conditions from the server's pipeline catalog. The current hand-maintained list includes `action.approved` and misses `action.queued` and `plan.reviewed`. Preview a sample event without starting a run. Show which guideline versions the next run will receive.
  - **Pass** — Edit the reference plan-review rule visually and round-trip YAML without changing unrelated rules. Test ordered matches, unmatched events, disabled roles and pinned context versions.

- [x] **14.5 Separate personal and administrative settings.** Group Account, contact preferences, Users and System by the person or installation being changed. Explain effective roles, tenant scope and consequences of disabling an account, restarting the server or rotating a credential. Keep advanced environment settings discoverable. Show all-tenant impact before a restart.
  - **Pass** — Change personal preferences without visiting administration. Admins can identify affected users and tenants before confirming. Test keyboard focus, cancellation and permission errors without exposing secrets.

- [ ] **14.6 Guide incident response.** Link global stop controls, incident list, detail and postmortem. Lead with affected work, containment state and the next recovery decision. Show who paused what, what will remain skipped and what resuming will do. Send policy follow-ups to the shared proposal flow with their incident attached.
  - **Pass** — Rehearse a repeated-action breaker with synthetic data. Pause, investigate, resolve and submit a linked policy proposal without unintentionally resuming work. Repeat the incident usability task.

- [x] **14.7 Make audit and reports useful without repeated full scans.** Replace full verification polling in both `Shell` and `AuditView` with shared per-tenant status showing time, coverage and anchor state. Verify incrementally between scheduled full checks. Keep manual full verification. Lead Audit with searchable event summaries and Reports with scope, date range and evidence links. Expand raw events on demand.
  - **Pass** — Opening ten tabs never starts ten verification jobs. Stale, unavailable, unanchored and broken states are distinct. A scheduled full scan detects historical edits in a disposable test database. Trace a report result back to its event.

## Phase 15 – Company pilot

- [x] **15.1 Enforce isolated execution.** Add a deployment-level requirement for isolated jobs that roles cannot weaken. Require an approved non-root runtime image, disposable checkout, scoped run credentials and controlled outbound access. Surface failed prerequisites in the readiness checklist. Document the permitted model endpoint and data boundary.
  - **Pass** — Run checkout, tests and a draft-PR rehearsal in a real disposable container. Verify no shared writable Git metadata, host fallback or production credentials. Test timeout, cancellation and cleanup. Keep shim tests for fast CI.
  - **Engineering evidence, 2026-12-14** — [Isolated execution](roadmap.md#isolated-execution) covers the internal network, scoped MCP, synthetic model, approved commit transfer and pinned PR review. The [operator guide](pilot-runbook.md#isolated-jobs) describes the runtime wrapper and remaining deployment checks.

- [x] **15.2 Establish corporate identity and offboarding.** Document the pilot identity provider decision. Integrate its sign-in and MFA requirements, map stable identities to tenant roles, revoke sessions on deactivation and verify ownership before linking an external approval identity. Default the trial to console decisions.
  - **Pass** — Exercise sign-in, wrong tenant, disabled user, session revocation and an unverified chat mapping in a test tenant. Document recovery if the provider is unavailable.
  - **Engineering evidence, 2026-12-14** — [Approval identity](roadmap.md#approval-identity) covers the signed MFA gateway, interactive ownership proof for eligible tenants, revocation and migration 047. [ADR 0056](decisions/0056-chat-ownership.md) records the identity decision.
  - [ ] **Site qualification** — Use the organization's upstream identity service and trusted gateway to repeat the [sign-in, offboarding and provider recovery checks](pilot-runbook.md#identity-and-offboarding). Keep decisions in the console.

- [x] **15.3 Scope authority.** Define a repository access matrix for viewing, proposing, approving and administering pilot work. Enforce it at service boundaries and verify via API tests. Require independent policy approval for the pilot even when an admin leaves. Document whether dual human sign-off is required and implement a quorum before enabling any operation that needs it.
  - **Pass** — Two projects in one tenant cannot see or approve each other's restricted work. An agent proposal with one human approval never counts as two signatures.
  - **Engineering evidence, 2026-12-14** — [Two synthetic projects](roadmap.md#project-access) shared one tenant. The [deployment grants](pilot-runbook.md#authority) cap account roles, bind agent credentials to one repository and select operations requiring two human approvals. The pilot allows draft PRs and keeps final merges in GitHub. [ADR 0052](decisions/0052-project-access.md).

- [x] **15.4 Define the data boundary.** Inventory what leaves the installation and what is stored in messages, run output, audit entries, backups and exports. Minimize sensitive content before append-only writes. Document retention, model-provider access, key rotation and export access. Show administrators what a new integration will receive before they enable it.
  - **Pass** — Trace a synthetic case through all storage and export paths. Prohibited values stay out of permanent records. Rehearse key rotation and verify existing encrypted settings still load.
  - **Engineering evidence, 2026-12-14** — [Synthetic case and export checks](roadmap.md#data-boundary) covered Postgres, runtime input and output, connector outcomes and the audit chain. A new backup restored both tenants after offline key rotation. [Handling guide](data-handling.md) · [Integration previews](usability.md#integration-previews--2026-12-14) · [ADR 0053](decisions/0053-data-boundary.md).

- [x] **15.5 Recover safely from uncertain effects.** Keep one active server per installation. Detect overlapping ownership before interrupting jobs. Give connector attempts stable identifiers and explicit reconciliation for uncertain results. Record and retry recoverable notification and artifact failures separately from the external action.
  - **Pass** — Interrupt a test delivery between remote acceptance and local recording. Recovery reconciles it or asks for a decision without blindly resending. A second instance cannot interrupt healthy runs. Notification failure does not repeat the underlying action.
  - **Engineering evidence, 2026-12-14** — [Interruption and retry tests](roadmap.md#effect-recovery) exercised overlapping startup, connector receipts, administrator checks, duplicate proposals and independent recovery of notices and artifacts. [Operator guide](shared-setup.md#check-an-uncertain-action) · [ADR 0054](decisions/0054-effect-recovery.md).

- [x] **15.6 Automate installation and recovery checks.** Separate readiness from liveness. Alert on queue age, failed notifications, stale jobs and anchor lag. Produce a versioned build and dependency inventory. Check dependencies in CI, upgrade a populated earlier build and rehearse restoring Postgres, the separately held settings key and external anchors. Update the installation runbook.
  - **Engineering evidence, 2026-12-13** — [Recorded results](roadmap.md#backup-and-recovery) cover a populated pre-Phase 17 build at migration 038, restore and upgrade through 043, settings decryption and independent anchor verification before any workers start. [Runbook](installation.md#7-backups-and-checks) · [ADR 0051](decisions/0051-offline-recovery.md).
  - [ ] **After the roadmap** — A second operator follows the [guide](pilot-runbook.md#recovery-rehearsal) in a disposable environment. Record recovery time, restored sequence and remaining manual work. Repeat from a tagged release when one exists. Keep this validation separate from the engineering queue.

- [ ] **15.7 Run a bounded pilot.** First complete the outstanding Phase 7 dogfooding exercise on 3–5 small internal tasks. Fix material usability blockers. With organizational authorization, compare 10–20 low-risk tasks on one repository against similar prior work. Use draft PRs, protected branches, human GitHub merges, no live customer messages, no production deployment rights and Shadow Mode off. Keep company data and observations outside the public repository.
  - **Pass** — Report review minutes, time to first reviewable PR, rework, defects, cost, abandoned cases, manual recoveries, traceability and the usability tasks above. Record a decision to expand, repeat or stop. Keep the company trial pending until real evidence exists.

## Phase 16 – Delivery and scale

- [x] **16.1 Track delivery beyond merge.** Add verified CI/CD events that identify the artifact, commit, environment and case. Show implemented, merged, deployed, verified and delivered as distinct milestones. Bind customer notification and ticket closure to verified delivery for projects that release separately. Preserve an explicit merge-only workflow for appropriate projects.
  - **Pass** — A merged but unreleased change stays open. Duplicate or out-of-order events never produce duplicate delivery messages. A failed staging check blocks the delivery path.

- [x] **16.2 Govern promotion and recovery.** Integrate one existing deployment system through a governed connector. Promote an immutable tested artifact, record environment approvals, observe health and link rollback outcomes to incidents. Keep production access disabled until the separate deployment review passes.
  - **Pass** — A staging drill promotes the reviewed artifact, detects a failed health check and verifies recovery. The case records the final deployed version and distinguishes a code revert from a deployment rollback.
  - **Engineering evidence, 2026-12-14** — The [Docker Engine drill](roadmap.md#staging-recovery) exercised successful delivery and an HTTP 503 followed by a separately approved rollback. The case retained the merge and the restored image. [ADR 0057](decisions/0057-docker-staging.md).
  - [ ] **Site qualification** — Verify the actual CI build, routing, probe, incident response and staging permissions in an authorized environment. Production stays with existing CI/CD and requires a separate deployment review.

- [x] **16.3 Measure capacity and remove repeated work.** Benchmark realistic queue sizes, long cases and multiple viewers. Share navigation and page requests, prevent overlapping polls, paginate history and fetch verification summaries without full screenshots. Lazy-load large editors. Compare API latency, database reads, queue delay, browser transfer and verifier CPU against baseline.
  - **Pass** — Record a reproducible load profile and before/after results. A long case still finds its newest review. Polling does not duplicate work or reset user input. Introduce parallel workers only if justified by measured demand and tested ownership, ordering and recovery.

## Phase 17 – Live workflow cockpit and no-code n8n setup

**Complete · 2026-12-13.** Both milestones and all items from 17.1 through 17.7, including 17.2a, are closed. The maintainer moved the manual checks for 17.3 and 17.5–17.7 to [after the roadmap](roadmap.md#after-the-roadmap). The [recorded evidence](roadmap.md#evidence--2026-12-13) covers implementation and isolated rehearsals. No separate-machine or participant trial is claimed.

An operator can open Home in the morning and see what ran overnight, what is running now, what failed and what needs a decision. An automation engineer can connect an existing n8n workflow to that same view using the two products' interfaces.

The [n8n connector](decisions/0024-n8n-connector.md) already handles proposals, execution and callbacks. [External references](decisions/0026-cases-for-things-in-other-systems.md) already connect several workflows to one case. A case lookup, an approval or a scheduled trigger alone cannot confirm that an agent started. Show only the activity the workflow or worker can confirm.

| What the operator sees on the same case | What justifies it |
| --- | --- |
| Implementation approved · Waiting for worker | The decision is recorded. No worker has confirmed a start. |
| Workflow running · Agent status unknown | n8n confirmed an execution. The worker has yet to report which agent is active. |
| Implementer is editing · Running for 16 min · Last update 12 s ago | The external worker identified the current stage and recently confirmed activity. The interrupted planner stays in history. |
| Contact lost · Last confirmed editing at 10:42 | The expected update is overdue. The outcome is unknown. Check the linked execution before retrying. |
| Review requested · Open the pull request | The worker finished and a specific decision is waiting. |
| Merged · Awaiting deployment | The exact PR merged. A later poll found the same ticket. The project still requires separate delivery evidence under 16.1. |

**Ownership.** Keep the reporting contract, shared console and reusable n8n templates in Trimtab. Keep project-specific mappings, worker instrumentation and executor workflows in the worker repository. Use the same public integration contract for both milestones. Defer a separately distributed n8n node until the templates demonstrate a need for one.

**Three capabilities.** An installation can combine them on the same case.

| Capability | Responsibility |
| --- | --- |
| Observe | Record what an external workflow reports. Reports confer no approval, execution authority or trusted verification status. |
| Govern | Route a selected effect through the Action Gateway before it happens. Retain the policy version, any human decision and the executor's result. |
| Manage | Use Trimtab's existing runner for roles it launches. Keep controls and budget enforcement specific to work Trimtab can actually control. |

### Milestone A – See work as it happens

- [x] **17.1 Show a confirmed external run on a case.** Start with a regression fixture containing an interrupted managed planner and a running external implementer. Add a guarded reporting API for start, progress, waiting and terminal outcomes. Bind the reporting identity and tenant to the credential. Keep the reported agent or step distinct from the authenticated sender. Associate each execution and attempt with its case. Audit changes in the same transaction. Show current activity and the age of the last confirmation in the case header.
  - **Pass** — The open case updates within ten seconds of receiving the start report, before any proposal. Reloading preserves the status. A workflow start alone leaves the agent unknown. Reusing the ticket opens no second case. Replaying a report creates no duplicate. Reject forged identities, cross-tenant access and attempts to update another reporter's run. No managed job is launched.
  - **Skipped work** — Accept a structured reason such as `already_completed` even when no agent started. A skip supplies no passing or failing check and cannot establish completion by itself.
  - **Implemented 2026-12-13** — [Reporting contract](reference.md#external-run-reports), [pipeline examples](pipeline.md#report-external-activity) and [local evidence](roadmap.md#evidence--2026-12-13).

- [x] **17.2 Instrument the existing ticket workflow and worker.** Rehearse on an isolated copy. Compare published workflow versions with the worker files and check API compatibility. Follow nightly findings, triage, planning, editing, verification, review, publication, revision and closure on one ticket. Report the actual active agent, stage, start, periodic confirmation and outcome, including failures before a proposal. Link the n8n execution, governed actions, checks and artifacts. Include runtime, model, duration and cost when available. Bound and redact summaries before storage.
  - **Pass** — A nightly regression, failed triage, retry and implementation all appear automatically on one case. A long worker call updates while n8n waits. Checks and the PR link to the right attempt. Unknown cost stays unknown. Empty polls and busy responses create no cases or failures.
  - **Rehearsed 2026-12-13** — [Six executions on one synthetic ticket](roadmap.md#evidence--2026-12-13), [reporting v2](reference.md#external-run-reports) and [attempt links](decisions/0044-external-attempt-evidence.md). The published installation still needs an upgrade. No live rollout or participant trial took place.

- [x] **17.2a Prevent a second implementation after a merge.** Let a participating workflow claim a step in Trimtab before calling the worker. Bind the claim to the authenticated tenant and caller. Check for active or completed work by case, step and request revision across execution IDs. Record a new claim and its audit entry in the same transaction as the check. Return a clear outcome of start, already running, already completed or needs reconciliation. Keep Observe passive and all existing action approvals in force.
  - **Evidence** — The source workflow filters out done and closed tickets. For a stale selection, Trimtab checks the merge linked to that implementation, even if ticket closure is delayed. Another PR on the case, a simulated action or a planner's text cannot prove completion. An explicit reopen or new request starts a new revision under the usual approval rules. Tag changes and repeated polls leave the revision unchanged.
  - **Pass** — In the isolated workflow, merge the PR, remove the PR tag, leave approval in place and poll again with a fresh execution ID. Repeat with a stale open ticket. Expect no agent call, proposal, failed verification, error tag or failure email. Test two simultaneous claims in Postgres. Only one can start. Reopen the ticket deliberately and verify one new implementation can start on the same case.
  - **Implemented and rehearsed 2026-12-13** — [Step claims](reference.md#external-step-claims), [source revision and rollout](pipeline.md#claim-a-step-before-starting-work), [Postgres and workflow evidence](roadmap.md#evidence--2026-12-13). The ticket source explicitly advances a numeric field on reopen. Claims never expire automatically. See 17.4 for recovery and delayed alerts. No live rollout took place.

- [x] **17.3 Give Home, Cases, the case header and Agents the same live status.** Show concurrent work, who owns each run, elapsed time, last confirmation, blockers and next action. Include recent outcomes on Home and update case ordering when external work progresses. Keep the Timeline for detail. Distinguish a worker waiting for approval from a worker that stopped reporting. Explain the scope of pause, cancel and restart before offering them. Warn about possible duplicate work when a run is active or contact was lost.
  - **Pass** — On desktop and phone, the case header shows the active agent, stage and last confirmation without opening history. Two active workers remain visible alongside a pending decision. A stopped planner cannot hide a live implementer. An observer can follow the source execution without being offered unsupported controls.
  - **After a merge** — Show a reported skip and its reason in history. Keep the confirmed merge and any remaining delivery step visible. The skip creates no warning or retry prompt. A failed deployment still names the failed step and offers the appropriate recovery action.
  - **Implemented 2026-12-13** — [Shared status](reference.md#case-activity) and [automated evidence](usability.md#shared-case-activity--2026-12-13). Eight open Chrome views picked up two workers and a decision in 4.8 seconds. The one-minute contact warning changes no persisted state. See 17.4 for the confirmation interval.

- [x] **17.4 Recover from missing updates and uncertain outcomes.** Define the expected update interval, mark overdue runs as contact lost and show when the console itself is offline. Reconcile on reconnect. Keep attempts distinct, ignore duplicate or late updates that would reopen finished work and recover missed approval callbacks by action ID. Make reporting failures visible at the source. Keep observation retries separate from execution retries.
  - **Pass** — Interrupt reporting mid-job, restart Trimtab, reconnect and deliver a delayed start after completion. The correct result survives. Drop a callback after a successful test write. Recovery produces one effect and one decision record. An uncertain write requires reconciliation before retry. Record the end-to-end rehearsal and outstanding gaps.
  - **Recovery** — Disconnect a worker after it claims a step. Reconcile the outcome before granting another claim. Missing contact alone proves neither failure nor completion.
  - **Alerts** — Designate one sender for each failure notice. Recheck the step and attempt before tagging a ticket or sending a notice, including retries. A delayed failure from a superseded attempt stays in history without an alert. Replay a genuine failure on the reopened ticket and verify one actionable alert identifies the current attempt. Test both Trimtab and the worker's own error branch.
  - **Implemented and rehearsed 2026-12-13** — [Recovery contract](reference.md#workflow-recovery), [ADR 0047](decisions/0047-workflow-recovery.md) and [isolated evidence](roadmap.md#evidence--2026-12-13). The console owns the current failure alert. Governed worker failures send no independent PR diagnostic, error tag or mail. Only the test ledger has automated receipt reconciliation in this step. Uncertain provider writes remain held.

### Milestone B – Connect another workflow without coding

- [x] **17.5 Set up a shared cockpit across machines.** Provide a packaged setup for a shared Trimtab service and a guided way to open or install the web console on each workstation. Support a separate n8n server. Explain required network paths, sign-in, permissions and credential ownership. Keep workflow credentials on the servers.
  - **Pass** — Separate administrator and auditor sessions see the same test case with the right controls. Setup needs no source checkout, build tools, hand-edited configuration or per-workstation database. Closing both clients leaves reporting active.
  - [x] **Implemented 2026-12-13** — [Windows ZIP and workstation setup](shared-setup.md). Two independent Chrome sessions on one host shared the extracted server across a restart. Closing both left reporting active.
  - [x] **Local handover rehearsal 2026-12-13** — [Installation and recovery checks](installation.md#windows-package-checks) cover interrupted Docker setup, local HTTPS sign-in, a supervised restart, a database outage and refusal to replace a lost key or missing volume. [Recorded evidence](roadmap.md#evidence--2026-12-13) uses one Windows host.

- [x] **17.6 Connect a workflow in Observe mode.** Provide a guided connection in Settings and importable n8n steps for reporting starts, progress, waits, results and errors. Let the engineer select a stable business reference, title, source link and safe fields from sample input. Preview what will be stored. Check authenticated delivery with a harmless sample and show the last successful report, partial coverage and connection errors.
  - **Pass** — Forms and field pickers configure an invoice workflow. Two executions for one invoice share a case. A different invoice gets its own. Test missing keys, revoked credentials and an unreachable server. No custom scripts, manual JSON or YAML, database access or worker-specific code are needed.
  - [x] **Implemented 2026-12-13** — Settings offers field selection, a local preview, a delivery check, stock n8n exports, last report and partial coverage. [Automated evidence](roadmap.md#evidence--2026-12-13) includes separate cases, revoked tokens, missing keys and a failed return check.

- [x] **17.7 Add approval to one step and document handover.** Offer a guided proposal, wait and executor template for a selected write. Test the return path before enabling it. Explain which steps are observed, which Trimtab can block and how to disconnect safely with pending work. Provide a repeatable installation and troubleshooting guide.
  - **Pass** — In the isolated invoice workflow, require approval above a chosen threshold. Verify automatic, approved, rejected and timed-out paths. Approval produces one test write, rejection produces none and timeout cannot bypass policy. Other steps remain visible. The [handover guide](shared-setup.md#handover-check) covers the approval boundary and safe disconnection.
  - **Repeat protection** — Offer the check from 17.2a in the template. Let the operator select the fields that identify an invoice and its revision. Run the same revision again under a fresh execution ID. It creates no second approval, write or failure notice. A corrected revision goes through policy again.
  - [x] **Implemented 2026-12-13** — [Guided approval and test ledger](shared-setup.md#add-a-governed-test-step). An idle Observe connection keeps its cases when upgraded. Automatic, approved, rejected, expired, repeated and corrected requests were exercised against disposable Postgres. A disconnected n8n instance ran the template and its authenticated executor.

## Agent oversight

This work follows [Phase 17](#phase-17--live-workflow-cockpit-and-no-code-n8n-setup). [Phase A](roadmap.md#product-direction) remains open for field observations. Start with a synthetic ticket that still has its approval label after an interrupted run. Two schedulers see the ticket again. The operator needs to know what will happen on the next poll and how to intervene from the case.

### Phase B

**Understand and control work from the cockpit.** Deliver the first three items together for one participating ticket workflow before expanding the dashboard.

- [x] **Case overview and decisions · 2026-12-14.** Separate current activity, work history and action details. Interleave agents, steering notes, decisions, reviews and results. Let people find their own decisions. Keep policy evidence in Audit Timeline. Give the PR reviewer one outcome selector and submit button. Keep the merge decision separate. Show unconfirmed runs and let an authorized operator hold new starts for a participating step. See [engineering evidence](roadmap.md#case-oversight) and [ADR 0059](decisions/0059-case-oversight.md).
  - **Walkthrough still needed** — Have a reviewer return to a case after a handoff, find their last decision and identify who acted next. Ask what will happen on the next source poll and which work a pause leaves running. Record time, wrong turns and any help required. Include a phone and a wide monitor.

- [ ] **B1 Explain where each run came from.** Trace the ticket and request revision through the triggering event or schedule, workflow and execution, worker, agent role and runtime to the proposed action and its executor. Show the requester when known, the authenticated reporter, and who approved the action separately. Distinguish reported details from verified identities. Link to the source execution when available. Show missing evidence explicitly.
  - **Engineering checks · 2026-12-15** — [Current activity](reference.md#case-activity) compares two workers with the same role. A managed run shows its requester or rule. An external attempt shows the reported start or registered connection. Expanding the origin explains the available controls and identifies the runtime when known. The [two-session check](usability.md#comparing-run-origins--2026-12-15) uses synthetic data. The timed human walkthrough remains open.
  - **Pass** — From Home, explain within 30 seconds why two agents with the same role are active, which one a person started in Trimtab and which one an external worker started, and who acts next. A manually opened case alone proves no agent started.

- [ ] **B2 Explain what each workflow does.** From a case, show which system schedules work, which worker runs it, which Trimtab rule or connection applies and which executor can write to the target. Identify the condition for the next start, including any source label, hold or [step claim](reference.md#external-step-claims). Distinguish configured behavior, observed activity and unknown upstream state.
  - **Engineering checks · 2026-12-15** — [Workflow roles](images/worker-controls-light.png) compares reported starts, reporting connections, actual pipeline triggers and configured action routes. The next poll uses the same evidence check as a grant. A versioned source observation can show missing or blocking labels. Without it the current upstream state stays unknown. The first eligible live handoff is still required.
  - **Published 2026-12-14** — One scheduled implementation workflow reports the queue rules, worker and trigger with a grant. The case separates the authenticated reporter from observed agent stages, links proposals to executions and explains the [next poll](reference.md#select-a-ticket-before-claiming). The implementation and closure schedules [both ran with empty queues](roadmap.md#case-oversight). Observe the first authorized handoff before accepting this item. Current labels, unreported requesters and independent schedulers remain unknown.
  - **Pass** — An operator can tell a scheduled n8n workflow from a webhook executor called by Trimtab, a reporting connection and a built-in pipeline rule. Show which can start an agent and which only handles a decision or its result. Do not infer this from a workflow name.

- [x] **B3 Intervene on one ticket.** Offer a durable hold on new starts for a selected case and step. Check it when granting work, including on later polls. Show separately whether a running worker can accept a stop request, whether pending actions can still execute and what resuming will allow. Show requested, acknowledged and confirmed outcomes. For unsupported controls, explain the limit and link to the responsible system. [Confirming a stop](reference.md#workflow-recovery) records evidence and sends no stop command.
  - **Implemented and rehearsed · 2026-12-15** — [Worker commands](reference.md#worker-commands) use the ordinary policy path. A held ticket retained its source label, another proceeded and competing grants respected the hold on a fresh server. The participating bridge confirmed a stop at a safe checkpoint. [Conditional lock tests](../apps/server/test/worker-commands.test.ts) kept a replacement lock intact and required separate resumption. Plain labels require manual source review. These were isolated checks. Existing installations still need a policy review and a compatible worker.
  - **Pass** — Place a hold from the case without editing the source label. Concurrent polls and a service restart start no new worker for the held step. Other tickets proceed. A lost acknowledgement leaves the outcome unknown. Resume preserves claims and completed effects, and at most one eligible attempt starts. A stale command cannot stop a later attempt.
  - **Recovery** — If a stale source lock blocks the next attempt, identify the exact condition and offer a governed repair from the case where supported. Verify the previous worker stopped and reconcile outstanding effects first. Test a changed label between preview and execution. Never clear a newer lock or silently override a hold.
  - **Authority** — Scope each command to the authorized project and target. Record the authenticated actor, reason, target and outcome in the append-only audit log transactionally with each change. Route external effects through policy and required approvals. Test rejected commands, duplicate delivery and a worker that cannot be reached.

- [x] **B4 Prioritize team attention.** Group work across authorized projects by ticket. Surface overlapping attempts, lost contact, failed checks, pending decisions and measured cost per ticket. Show the last confirmation and flag incomplete costs.
  - **Implemented and rehearsed · 2026-12-15** — [Ticket attention](reference.md#ticket-attention) groups activity by project case. Tests covered a parallel review, overlapping implementers, failed checks outside the recent page, a partial cost and direct keyboard navigation to the pending decision. Cost coverage depends on the worker reports.
  - **Pass** — A team member can identify the blocked ticket, distinguish parallel review from duplicate implementation and open the next decision without inspecting worker logs.

### Phase C

**Simplify connections.** Carry the same activity and control model into existing automations.

- [x] **C1 Reuse the integration.** Provide reusable n8n subworkflows and a guided worker registration path. Document reporting, claims, commands and action proposals for direct clients using REST or MCP where supported.
  - **Implemented and rehearsed · 2026-12-15** — [Connect a worker](workers.md) provides registration, a credential check and four reusable helpers for existing parents. The [isolated n8n exercise](../apps/console/test/worker-n8n.integration.ts) verifies the parent ID and grant behavior against a loopback fixture. The [Postgres exercise](../apps/server/test/worker-kit.test.ts) combines two workflow identities and a direct worker on one case. Eight concurrent submissions of a keyed write produced one action. Unkeyed clients keep their existing behavior. No live workflow was changed.
  - **Pass** — Two workflows and a direct worker can contribute to one ticket history. Repeated delivery creates no duplicate work or effects.
- [x] **C2 Discover and verify coverage.** Offer read-only discovery of accessible n8n workflows. Suggest mappings for triggers, workers and writes. Let an operator choose the steps to observe or govern and test each connection before activation.
  - **Implemented and rehearsed · 2026-12-15** — [Discover existing steps](workers.md#discover-existing-steps) reads workflow metadata on demand. A selected reporter tests the wired step and an administrator activates that version. [Postgres tests](../apps/server/test/workflow-steps.test.ts) verified that only an executed policy action on the mapped run established write coverage. An [integrated browser exercise](../apps/console/test/activity.integration.ts) followed an observed trigger to its case. A separate offline n8n exercise ran the generated check and helper. Operators still wire the parent and remove alternate write paths. No live instance was connected.
  - **Pass** — Discovery changes no live workflow. Show unverified, observed, controllable and policy-enforced capabilities per step. A successful heartbeat alone never establishes control over a write.

### Phase D

**Evaluate where orchestration belongs.** Keep specialized build and test logic in the worker.

- [x] **D1 Compare one workflow end to end.** Replay the same synthetic ticket through the current n8n route and an isolated direct route. Compare setup and maintenance effort, visibility, time to intervene, recovery after interruption and duplicate prevention.
  - **Evaluated · 2026-12-15** — [ADR 0064](decisions/0064-implementation-scheduler.md) keeps n8n as the only implementation scheduler. The [paired replay](workers.md#rehearse-the-implementation-workflow) and a separate check with the existing export and bridge exercised the same three revisions. Both routes preserved the approval gate and prevented duplicate delivery. The direct client remains a test fixture. No switch or live write was made.
  - **Pass** — Record an ADR for that workflow with the evidence, trade-offs and decision. Any proposed switch preserves case history, claims, approvals and audit evidence, names a single active scheduler and includes a tested rollback. Retaining n8n is a valid outcome.

### Phase E

**Decision readiness follow-up · 2026-12-16.** [ADR 0066](decisions/0066-decision-readiness.md) covers review waits, revision requests and stale decisions. The [regression tests](../apps/server/test/decision-readiness.test.ts) exercise a waiting merge, signed revision callback, fresh commit, duplicate proposal and a late block before execution. The console keeps held work visible on its case.

**Case status and live steps · Implemented 2026-12-16.** Find each running step directly on the case list. When triage explains an existing feature, see whether the request is resolved in both places. The remaining participant and installation checks are recorded below.

**Baseline.** Cases already stored `open` or `closed`, but the console put closure in a hint and the case service had no close transition. One `clickup.triage.reply` path grouped existing features, intended behavior and vague requests together. A successful reply proves only that action ran. A tag such as `agent-checked` says nothing about the ticket's status.

Use a synthetic request for an export feature that already exists. Keep case state, ticket state and current work separate.

| What happened | Beside the case title | Beside the ticket link | Current activity or result |
| --- | --- | --- | --- |
| Triage needs details | Open | ClickUp · To do | Waiting for requester |
| Instructions posted, close awaiting approval | Open | ClickUp · To do | Review closure · Already implemented |
| Close response lost | Open | ClickUp · Unconfirmed | Check ticket before retrying |
| Closure verified | Closed | ClickUp · Complete | Already implemented · Instructions posted |
| A later observation shows the ticket reopened | Closed | ClickUp · To do | Status mismatch · Review reopening |

- [x] **E1 Put status where people scan.** Share one indicator across Home, Cases and the case header on every tab. Put a blue outlined circle and **Open** or a green circled check and **Closed** before the title, visible even with a long title on a phone. Keep the opened date secondary. Show the observed status and confirmation time at the ticket link. Mark missing or stale evidence explicitly. Flag disagreement in **Needs attention** and link to the next safe action. Keep the resolution reason, time and actor in Work history.
  - **Checked · 2026-12-16** — [Desktop](images/case-status-light.png) and [phone](images/case-status-phone-dark.png) views, both themes, keyboard review of an earlier answer and a change to Closed without reloading. The status check is explicit and the last observation is timestamped. Viewing a case never polls the provider.
  - **Source** — Return the latest authorized ticket observation in the case summary and detail. Bind it to the linked ticket and revision. Start with **Status unknown** for a link alone. Have the integration read back status after a write and on reconciliation, including for closed tickets that no longer appear in the work queue. Keep provider credentials and calls out of the browser.
  - **Pass** — Test open and idle, closed, unlinked, unknown and conflicting states. Refresh the case detail alongside [live activity](reference.md#case-activity) so a second session sees a change without reloading. A completed run, a merged PR or an empty queue alone leaves the case open.

- [ ] **E2 Draw the eye to running work.** Put one small animated icon and a short verb on the first line of a running case. Repeat it beside each live step in Current activity and Runs & Pipeline. Show a count for parallel runs and identify each separately inside the case. Keep earlier steps still.
  - **Implemented · 2026-12-16** — The browser regression places one active case among ten, checks both running steps before any interaction and observes a transition to waiting. Tested reduced motion, local playback, light and dark at 390 and 1280 pixels. The timed participant check remains open.

  | Confirmed activity | Suggested 16 px icon and motion |
  | --- | --- |
  | Triaging or reviewing | Blue magnifier sweeps gently |
  | Planning or editing | Blue pencil draws a short stroke |
  | Verifying | Blue checks light in sequence |
  | Publishing or closing | Blue arrow moves along its shaft |
  | Other running work | Blue rotating arc with the reported stage or “Workflow running” |

  - **Evidence** — In `case-progress.ts`, separate running from the broader active counts used for duplicate prevention. Animate a tracked running managed job or a current running external attempt with fresh confirmation. Label workflow-only reports as such. Keep queued, waiting, stopping, unconfirmed, superseded and finished steps still. Stop motion on stale or offline data and at the [60-second external contact deadline](reference.md#case-activity). A hold on new starts leaves a confirmed running step visible.
  - **Accessibility** — Use static amber clocks for waits, pause bars for holds, red alerts for failures and a broken link for lost contact. Respect reduced motion by default. Offer a local play or pause preference without changing system settings. Keep the active step highlighted with shape and text even when still. Announce state changes only and avoid layout shifts.
  - **Pass** — Test transitions without reload, including two workers where one waits. Check the motion preference in both themes at phone and desktop widths. Ask a participant to find the running case among ten and name the step within five seconds without opening history.

- [ ] **E3 Close requests already satisfied at triage.** Give the worker a structured **Already implemented** outcome with instructions and no automatic follow-up assignment. Keep clarification, ambiguous replies and implementation candidates open. Never classify historical comments by text. Let an authorized operator review an earlier reply and propose closure without resending it.
  - **Implemented and rehearsed · 2026-12-16** — [ADR 0065](decisions/0065-case-resolution.md) places verification in the ticket service and commits closure with execution in the same transaction. The [disposable database tests](../apps/server/test/case-resolution.test.ts) and separate worker replay cover the synthetic path. [Installation qualification](reference.md#answered-feature-requests) on a real isolated list remains open.
  - **Ticket** — After a confirmed real reply, propose a separate close for the same project, ticket and request revision. Show the reason and configured terminal status for that list (for example, **Complete**). Use the existing policy, required approvals and real executor. Preserve [delivery gates](reference.md#release-evidence). An unavailable mapping, blocked action or simulation leaves the case open with a reason.
  - **Case** — Verify the actual terminal status at the source. In `CaseService`, close only after checking under lock that the revision still matches and no work, decisions or effects remain outstanding. Record the authenticated actor, reason, evidence and action reference with the transition in one audited transaction. Keep the policy version on the decision. Block new managed starts and step grants on a closed case. A deliberate reopen preserves identity and history and requires a fresh revision for new implementation work.
  - **Pass** — Rehearse with disposable Postgres and a synthetic ClickUp executor. Cover denied access, stale targets, a racing start, rejection, failed close and a lost response after a successful write. Read back before retrying. Replaying a receipt after restart yields one reply, one ticket transition and one case closure. A late receipt cannot close a reopened request. Verify the audit chain. Qualify the actual worker, policy and list mapping separately before rollout.

## Completion and handover

For each package, add a failing regression test first for fixes, cover pure logic with unit tests and persistence with real Postgres. Use only a disposable `_test` database. Run `npm run check` before committing and `npm run build` for console work. Keep CI green after pushes.

For every UI package, check the changed flow in a browser in light and dark themes, at desktop and phone width, and by keyboard. Include empty, loading, error, permission-denied and stale-data states. Check shared drawers, dialogs, badges, tables, toasts, focus return and error boundaries in context. Record which flows were checked and any outstanding human validation. Add browser regression coverage for the main journeys beginning in 11.1.

Preserve guarded identities, policy versions and transactional append-only audit entries. Never rewrite historical entries during migrations. Update the relevant guides, screenshots, contracts and ADRs with each change. Mark the checkbox only after its pass criteria are met and record the date, evidence and deviations in the roadmap.

**Deferred scope.** Revisit the remaining Phase 6 installation, Jira, GitLab and policy-template work when a real workflow needs it. Keep prioritization and capacity planning in the existing tracker. Multiple active servers, additional deployment providers and a bespoke CI system are outside the pilot.
