# Trimtab development plan

[Roadmap](roadmap.md) · [Policy](#phase-11--policy-management) · [Everyday work](#phase-12--everyday-work) · [Merges](#phase-13--merge-integrity) · [Setup](#phase-14--setup-and-operations) · [Pilot](#phase-15--company-pilot) · [Delivery](#phase-16--delivery-and-scale)

**Start with 11.1.** Work in numerical order. Each checkbox describes a reviewable outcome and a check a reviewer can repeat. Keep the product usable after every package. A request to “implement the next package” means the first unchecked item, including its tests, documentation and evidence.

**Rollout limit.** Keep final merges in GitHub and production deployments in existing CI/CD throughout the pilot. Use synthetic cases and isolated test integrations for development. A completed UI package never grants additional authority to an agent or a person. Keep current personal installations usable. Apply stricter company requirements through an explicit deployment configuration and document any necessary migration.

**External dependencies.** The identity provider, repository rules and deployment system depend on the pilot environment. Use test fixtures until those choices are known. If an external trial is pending, record the missing evidence, leave its checkbox open and continue independent engineering work. Never count a simulated exercise as a live pilot.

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

- [x] **12.4 Give decisions one consistent view.** Share `ActionCard`, `AmendForm`, `SchemaFields` and `PolicyDiff` across Inbox and Cases. Present the proposed effect, target, reason, material changes, required evidence and blocking conditions before action buttons. Keep full content available. Group decisions ready now separately from those waiting on a reviewer. Preserve keyboard navigation and selection by ID during refresh.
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

- [ ] **15.1 Enforce isolated execution.** Add a deployment-level requirement for isolated jobs that roles cannot weaken. Require an approved non-root runtime image, disposable checkout, scoped run credentials and controlled outbound access. Surface failed prerequisites in the readiness checklist. Document the permitted model endpoint and data boundary.
  - **Pass** — Run checkout, tests and a draft-PR rehearsal in a real disposable container. Verify no shared writable Git metadata, host fallback or production credentials. Test timeout, cancellation and cleanup. Keep shim tests for fast CI.

- [ ] **15.2 Establish corporate identity and offboarding.** Document the pilot identity provider decision. Integrate its sign-in and MFA requirements, map stable identities to tenant roles, revoke sessions on deactivation and verify ownership before linking an external approval identity. Default the trial to console decisions.
  - **Pass** — Exercise sign-in, wrong tenant, disabled user, session revocation and an unverified chat mapping in a test tenant. Document recovery if the provider is unavailable.

- [ ] **15.3 Scope authority.** Define a repository access matrix for viewing, proposing, approving and administering pilot work. Enforce it at service boundaries and verify via API tests. Require independent policy approval for the pilot even when an admin leaves. Document whether dual human sign-off is required and implement a quorum before enabling any operation that needs it.
  - **Pass** — Two projects in one tenant cannot see or approve each other's restricted work. An agent proposal with one human approval never counts as two signatures.

- [ ] **15.4 Define the data boundary.** Inventory what leaves the installation and what is stored in messages, run output, audit entries, backups and exports. Minimize sensitive content before append-only writes. Document retention, model-provider access, key rotation and export access. Show administrators what a new integration will receive before they enable it.
  - **Pass** — Trace a synthetic case through all storage and export paths. Prohibited values stay out of permanent records. Rehearse key rotation and verify existing encrypted settings still load.

- [ ] **15.5 Recover safely from uncertain effects.** Keep one active server per installation. Detect overlapping ownership before interrupting jobs. Give connector attempts stable identifiers and explicit reconciliation for uncertain results. Record and retry recoverable notification and artifact failures separately from the external action.
  - **Pass** — Interrupt a test delivery between remote acceptance and local recording. Recovery reconciles it or asks for a decision without blindly resending. A second instance cannot interrupt healthy runs. Notification failure does not repeat the underlying action.

- [ ] **15.6 Prove installation and recovery.** Separate readiness from liveness. Alert on queue age, failed notifications, stale jobs and anchor lag. Produce a versioned build and dependency inventory. Check dependencies in CI, upgrade a populated previous release and rehearse restoring Postgres, the separately held settings key and external anchors. Update the installation runbook.
  - **Pass** — A second operator follows the guide in a disposable environment. Record recovery time, restored sequence and remaining manual work. Verify settings decrypt and the restored history matches its independent anchors before workers resume.

- [ ] **15.7 Run a bounded pilot.** First complete the outstanding Phase 7 dogfooding exercise on 3–5 small internal tasks. Fix material usability blockers. With organizational authorization, compare 10–20 low-risk tasks on one repository against similar prior work. Use draft PRs, protected branches, human GitHub merges, no live customer messages, no production deployment rights and Shadow Mode off. Keep company data and observations outside the public repository.
  - **Pass** — Report review minutes, time to first reviewable PR, rework, defects, cost, abandoned cases, manual recoveries, traceability and the usability tasks above. Record a decision to expand, repeat or stop. Keep the company trial pending until real evidence exists.

## Phase 16 – Delivery and scale

- [x] **16.1 Track delivery beyond merge.** Add verified CI/CD events that identify the artifact, commit, environment and case. Show implemented, merged, deployed, verified and delivered as distinct milestones. Bind customer notification and ticket closure to verified delivery for projects that release separately. Preserve an explicit merge-only workflow for appropriate projects.
  - **Pass** — A merged but unreleased change stays open. Duplicate or out-of-order events never produce duplicate delivery messages. A failed staging check blocks the delivery path.

- [ ] **16.2 Govern promotion and recovery.** Integrate one existing deployment system through a governed connector. Promote an immutable tested artifact, record environment approvals, observe health and link rollback outcomes to incidents. Keep production access disabled until the separate deployment review passes.
  - **Pass** — A staging drill promotes the reviewed artifact, detects a failed health check and verifies recovery. The case records the final deployed version and distinguishes a code revert from a deployment rollback.

- [x] **16.3 Measure capacity and remove repeated work.** Benchmark realistic queue sizes, long cases and multiple viewers. Share navigation and page requests, prevent overlapping polls, paginate history and fetch verification summaries without full screenshots. Lazy-load large editors. Compare API latency, database reads, queue delay, browser transfer and verifier CPU against baseline.
  - **Pass** — Record a reproducible load profile and before/after results. A long case still finds its newest review. Polling does not duplicate work or reset user input. Introduce parallel workers only if justified by measured demand and tested ownership, ordering and recovery.

## Completion and handover

For each package, add a failing regression test first for fixes, cover pure logic with unit tests and persistence with real Postgres. Use only a disposable `_test` database. Run `npm run check` before committing and `npm run build` for console work. Keep CI green after pushes.

For every UI package, check the changed flow in a browser in light and dark themes, at desktop and phone width, and by keyboard. Include empty, loading, error, permission-denied and stale-data states. Check shared drawers, dialogs, badges, tables, toasts, focus return and error boundaries in context. Record which flows were checked and any outstanding human validation. Add browser regression coverage for the main journeys beginning in 11.1.

Preserve guarded identities, policy versions and transactional append-only audit entries. Never rewrite historical entries during migrations. Update the relevant guides, screenshots, contracts and ADRs with each change. Mark the checkbox only after its pass criteria are met and record the date, evidence and deviations in the roadmap.

**Deferred scope.** Revisit the remaining Phase 6 installation, Jira, GitLab and policy-template work when a real workflow needs it. Keep prioritization and capacity planning in the existing tracker. Multiple active servers, additional deployment providers and a bespoke CI system are outside the pilot.
