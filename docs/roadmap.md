# Roadmap

See the [product direction](#product-direction), [concepts](concepts.md) and [target architecture](architecture.md).

## Next up

**In progress · [Maintainer round trip](#after-the-roadmap).** The planned feature work is complete through [15.2](#approval-identity) and [16.2](#staging-recovery). The maintainer paired a Windows desktop with the existing server and signed in successfully. Next, compare one synthetic case in both browsers. Keep Phase 17 closed. Record reproducible issues as follow-up work against the tested build.

Use this sequence for handover. The numbers in the [development plan](development-plan.md) identify original requirements. The checks still open there need a participant, an operator or an authorized provider.

| Order | Work | Evidence |
| --- | --- | --- |
| 1 · Maintainer | Follow one synthetic case from installation through review, failure and recovery. | Record the build digest, role, steps, expected behavior and actual result. |
| 2 · Fixes | Resolve findings, add regressions and refresh the package. | Repeat affected steps on the corrected build. |
| 3 · Validation | Run the participant walkthroughs, second-operator recovery and internal exercise. Qualify external services only in authorized environments. | Record observations separately and decide whether the bounded [15.7 pilot](development-plan.md#phase-15--company-pilot) can start. |

**Engineering checkpoint · 2026-12-14.** [15.1](#isolated-execution), [15.2](#approval-identity), [15.3](#project-access), [15.4](#data-boundary), [15.5](#effect-recovery), [15.6](#backup-and-recovery), [16.1](reference.md#release-evidence), [16.2](#staging-recovery), [16.3](capacity.md) and [Phase 17](#phase-17--live-workflow-cockpit-and-no-code-n8n-setup) have engineering evidence. The open walkthroughs in 11–14 are grouped below. The earlier phase descriptions and dated results remain as project history.

### Windows build for the round trip

The original checksums below identify the earlier migration 047 rehearsal. The [case oversight build](#case-oversight) includes migration 048.

**First finding · 2026-12-14.** The server launcher accepted a hostname, then failed to reach the Docker Desktop Linux engine. This made a second server installation look like the way to join a shared workspace. The updated launcher checks Docker first and starts locally without DNS. Existing server credentials and pending installations survive a retry. The [pairing tool](decisions/0058-lan-pairing.md) connects a Windows browser to one running installation. Company-managed HTTPS remains available.

| Local build on 2026-12-14 | SHA-256 |
| --- | --- |
| `dist/Trimtab-Windows.zip` | `fa908e3277a2e93e6a58526e12b3df8afa7bdd8a74dec8a7b3b6086c7ea97258` |
| `dist/Pair Trimtab.exe` | `db9c07e3b4a92d9d6de29072b98429079230f6c9389ab20fe19b0ec32c582477` |

Both checksums verified and 253 packaged files matched the workspace, including the desktop tool, launchers, console, guide and migrations through 047. The build includes no live provider setup. Rebuilds have their own checksums. Keep generated output outside Git. Read the [upgrade notes](installation.md) before using existing data.

| Automated check | Result on 2026-12-14 |
| --- | --- |
| `npm run check` | Lint, type checks and 539 tests passed, including unavailable Docker, preserved setup state, certificate verification and subnet checks. |
| `npm run test:browser` | 124 Chrome tests passed, including workstation instructions at phone and desktop widths in both themes. |
| `npm run test:package` | The extracted server kept both roles on the same case through a restart. Reporting continued after both clients closed. |
| `npm run test:handover` | The packaged launcher recovered after an unavailable Docker engine. First sign-in worked locally. The packaged desktop tool verified the temporary certificate in check-only mode. Both HTTPS clients recovered the case after restarts and the audit chain verified through entry 22. |
| `npm run test:staging` | Earlier feature checkpoint. Both Docker Engine drills passed. Healthy delivery and failed deployment with incident recovery are [recorded below](#staging-recovery). |
| `npm run test:recovery` | Earlier feature checkpoint. Two tenants upgraded through 047. Legacy identity claims lost authority and backup verification passed after key rotation. |

## Product direction

**In progress · 2026-12-14.** Make Trimtab the place where a team can identify who started work, understand what is running and intervene on the right ticket. Keep the team's tracker for requests. A case brings together attempts, decisions and results whether a person, an external workflow or a Trimtab pipeline starts the work. Running agents in Trimtab remains optional.

The [handover checks](#after-the-roadmap) and Phase 17 evidence stand. **Phase A is open** for the maintainer's field observations. Record private examples separately and carry reproducible scenarios into the [development plan](development-plan.md#agent-oversight). The first reported problem is already clear. An operator can see an agent but cannot tell what started it or prevent the next scheduled attempt without editing a ticket label.

| Order | Work | What success looks like |
| --- | --- | --- |
| [B · Understand and control work](development-plan.md#phase-b) | Start with run origins, workflow responsibilities and intervention on one case. | From the cockpit, explain a run and prevent its next start without editing the ticket. Verify separately what happened to work already running. |
| [C · Simplify connections](development-plan.md#phase-c) | Reuse reporting and control steps across n8n workflows and independent workers. | An operator can see which steps report activity, accept commands or require approval, and where coverage ends. |
| [D · Evaluate orchestration](development-plan.md#phase-d) | Compare one existing workflow with a direct integration using the same case and controls. | Record a decision to retain, simplify or replace that workflow based on evidence. No migration is assumed. |

### Case oversight

**First Phase B package · 2026-12-14.** Opening a case now shows current work and a [chronological history](reference.md#work-history). People can filter their decisions and find the corresponding review, note or proposal. The PR inspector separates feedback from authorization to merge. The wide view places pending work beside history. Steering and recovery live under **Actions & Undo**. [Wide preview](images/case-overview-light.png) · [Phone preview](images/external-activity-phone-dark.png).

The [step hold](reference.md#hold-new-starts) works for participating clients on a case where at least one grant exists. The original reporter still owns the claim. Migration 048 and [ADR 0059](decisions/0059-case-oversight.md) cover the durable state and the use of the existing non-start response. No source label changes. A hold cannot stop work that already has permission to start.

**Engineering evidence.** Postgres tests cover more than 50 confirmations, a vote without a comment, two-person approval, amendments, matched PR text, credential and project checks, stale commands, competing polls and unaffected steps. The browser integration opened eight live views, then exercised a hold and resumption through an approver session. The recovery drill restored two populated tenants from migration 038 through 048 and verified their history after key rotation.

The full check passed 544 tests. The final console passed lint, type checks, 135 browser tests and two [live activity tests](../apps/console/test/activity.integration.ts). Cases without external reports also show direct proposals by submission time. The proposing agent, actual executor and any known managed run remain distinct. See the [walkthrough and screenshots](usability.md#returning-to-a-case--2026-12-14).

| Windows artifacts · 2026-12-14 | Verified SHA-256 |
| --- | --- |
| `dist/Trimtab-Windows.zip` | `c8054124d70facc3f534ba2fe2af09937d83080dd58568c1dbb2059367e929ec` |
| `dist/Pair Trimtab.exe` | `96dd77898e898ca2f3d1002a6a3a947223cf16eed9bc693fa6e1e95f0656b225` |

Both packaged rehearsals passed on Windows. The administrator held a step, an auditor saw the hold and two competing polls received no grant after restart. A separate disposable installation kept two HTTPS sessions and the case through a supervised restart and a database outage. Its audit verified through entry 22.

**Ticket selection and origin · 2026-12-14.** One isolated ticket workflow uses [ordered selection](reference.md#select-a-ticket-before-claiming) before opening the selected case. Its first grant records the reported trigger, worker, queue and label conditions. The case shows these facts alongside the authenticated reporter, request revision and current hold. Earlier direct proposals stay visible when the first reported run arrives. [ADR 0060](decisions/0060-poll-selection.md) explains the separate selection and start checks. This change uses the existing audit format and migration 048. The Windows artifacts above predate this package.

The two-ticket rehearsal exercised a stale selection, an interrupted worker, a hold with the approval label retained, a second ticket that proceeds and one grant after two schedulers race on resume. The disconnected n8n run used synthetic responses. Browser tests cover the explanation and proposal link in both themes at 390 and 1920 pixels.

**Published schedules · 2026-12-14.** The implementation and merged-PR closure workflows are live on one installation. The operator reconciled the earlier decisions before the switch. We verified the bridge's authenticated readiness, matched its outcome read to an earlier proposal from the unchanged scheduler credential and checked the ticket queues. Both published definitions matched the reviewed exports. The first scheduled polls succeeded with no eligible work. We also restored the previous definitions from a protected backup in an isolated instance. Keep an independent backup because the scheduler can prune its version history on restart.

**Still open.** Observe the first eligible ticket through selection, grant, worker reporting, decision and closure. An empty poll exercises neither the scheduler's authenticated selection request nor a provider write. Complete the [operator walkthrough](development-plan.md#phase-b). Source-side stop acknowledgement, safe repair of stale labels, coverage across schedulers and complete cost attribution remain open. Keep the earlier Phase 17 checks separate.

## After the roadmap

The maintainer is testing a second PC against one server. One person can use separate browser profiles for different test accounts. Keep Phase 17 closed. Use synthetic data, omit credentials and keep private observations outside this repository.

| In one pass | What to check | Original items |
| --- | --- | --- |
| Connect and reconnect | [Windows pairing](shared-setup.md#connect-a-windows-desktop) and sign-in on a separate PC succeeded on 2026-12-14. Compare case activity with a second role, reopen sharing after a server restart and check the saved link. | 17.3, 17.5 |
| Check access | Disable a test approver and verify the open session loses access. Re-enable the account and sign in again. Chat stays off unless configured. | 15.2 |
| Configure the team | Create a managed role, check its grants, review an improvement, register an external agent and rotate its token. Preview a policy change and compare the decision before and after independent approval. | 14.2, 11.6 |
| Start and follow one case | Connect a test n8n workflow. Reuse its ticket, follow the current attempt, explain who acts next and decide a governed step in the [test ledger](shared-setup.md#add-a-governed-test-step). | 17.6, 17.7, 12.2 |
| Review and recover | On a test PR, find a failed check, request a change, confirm that a new head needs review and check the approval target. Rehearse a pause, incident and recovery. Confirm a retry cannot repeat a completed effect. Disconnect the workflow safely. | 13.4, 14.6, 17.7 |
| Check delivery | With a separate staging fixture, inspect **Release progress** after a failed deployment and approved rollback. Confirm which image was restored and that the source remains merged. Leave this step for site qualification if no fixture is available. | 16.1, 16.2 |

**Separate validation.** Repeat the [handover check](shared-setup.md#handover-check) and [usability tasks](development-plan.md#how-to-judge-the-redesign) with participants and the [recovery rehearsal](pilot-runbook.md#recovery-rehearsal) with a second operator. Record recovery time, the last verified entry in each tenant, any gap and any steps that needed assistance. These observations remain outstanding.

**Before a company rollout.** Verify [one IT-managed HTTPS address](shared-setup.md#company-https), certificate renewal, supervised startup after reboot and signed distribution. Check that staff can sign in from a browser without local administrator permissions. Verify the identity provider, model proxy, repository protections and staging integration in the authorized environment. The [15.7 pilot](development-plan.md#phase-15--company-pilot) starts with the Phase 7 internal exercise on 3–5 tasks. A comparison on 10–20 tasks requires separate authorization. Keep final merges in GitHub and production deployments in existing CI/CD.

## Phase 17 · Live workflow cockpit and no-code n8n setup

**Complete · 2026-12-13.** All [Phase 17 items](development-plan.md#phase-17--live-workflow-cockpit-and-no-code-n8n-setup) are closed, including 17.2a and both milestones. No test installation or participant session is required to continue development.

1. **[Milestone A · See work as it happens](development-plan.md#milestone-a--see-work-as-it-happens).** The console follows a ticket through the external worker and shows active agents, progress, waits, failures and lost contact alongside runs started by Trimtab.
2. **[Milestone B · Connect another workflow without coding](development-plan.md#milestone-b--connect-another-workflow-without-coding).** The shared Windows package and guided n8n setup support observation and approval of a selected step.

**Rollout boundary.** Use the [shared Windows package and n8n guide](shared-setup.md). The supplied executor is a synthetic test ledger. Production provider writes, real credentials and live ticket workflows remain outside this rehearsal.

### Evidence · 2026-12-13

- **17.1** · The original case still showed an interrupted planner after ten seconds. With [migration 039](../packages/db/migrations/039_external_runs.sql) and the [reporting contract](decisions/0043-external-run-reports.md), two open Chrome views showed an external implementer editing 2,911 ms after sending the start report in a local rehearsal. Both retained the update after reload and followed waiting and success. The test used a synthetic ticket, the built console, local HTTP and Postgres. No action was proposed or additional managed job started.
- Postgres tests cover ticket reuse, concurrent duplicate starts, immutable outcomes, distinct attempts, rejected identity overrides, cross-tenant access, reporter ownership and a skip without verification or delivery evidence. [Browser checks](usability.md#external-activity--2026-12-13) cover both themes, phone width, unknown agent, keyboard navigation and stale reports.
- **17.2** · Before editing, all ten published workflows matched the worker checkout's nodes and connections after normalizing generated UUIDs and line endings. Six executions shared one synthetic case across a nightly regression, failed triage, retry, implementation, revision and closure. An editing agent confirmed progress repeatedly before returning. Three checks linked to their respective attempts. The PR linked to the publication action. A sign-in failure produced no proposal or check. The audit chain verified. Empty polls and competing requests stopped before opening another case.
- The worker repository contains the generated workflows, test harness and version comparison. The rehearsal exercised generated expressions, the real Trimtab policy, API and Postgres with simulated agents and executor responses. A separate disposable n8n 2.45.6 container ran the expressions offline. No live workflow changed. The deployed API returned 404 for both reporting routes during 17.2.
- **17.2a** · [Postgres regressions](../apps/server/test/external-claims.test.ts) gave two simultaneous executions one start and one skip. Replays issued no new grant. A watched merge completed only the linked implementation. An unrelated PR, simulated publication or merge, planner summary and unconfirmed result supplied no proof. A failed deployment remained failed.
- The isolated worker rehearsal merged synthetic PR 7 after a review revision. With approval retained and the PR tag absent, fresh polls before closure and with a stale open copy both stopped at `already_completed`. Done and closed tickets were filtered out. No second agent call, proposal, failed check, error tag or failure email followed. Advancing `Implementation revision` to 2 started one new implementation on the same case. PR 8 required a fresh merge decision. The audit chain verified. Worker tests also excluded the old merge from closure of the reopened ticket. A disconnected n8n 2.45.6 container checked the selector and four claim outcomes.
- **17.3** · The [local browser rehearsal](usability.md#shared-case-activity--2026-12-13) updated all eight open views in 4.8 seconds. A [repeat during Windows handover](../apps/console/test/activity.integration.ts) took 5,312 ms. Both measure screen updates only. Both workers and the pending decision stayed visible. The stopped planner remained in history. [Postgres coverage](../apps/server/test/external-runs.test.ts) checks that new reports reorder cases, long waits survive the list limit and repeated skips preserve the last outcome.
- [ADR 0046](decisions/0046-case-activity.md) explains the provisional one-minute warning, the shared merge check and the independent release evidence. A skipped implementation leaves a confirmed merge and remaining deployment visible. The failed deployment fixture offered a linked incident to an approver. No rollback runs from that control.
- **17.4** · [Recovery tests](../apps/server/test/external-claims.test.ts) verified that a delayed failure after a confirmed merge remains in history. Two worker failure branches replayed on a reopened ticket left a single current alert. The governed bridge no longer posts its own revision diagnostic. Its 27 offline checks and two synthetic ticket rehearsals passed. Dropping callback results after execution and reading by action ID twice left one decision and one effect. An administrator can close a stopped claim with evidence and the current sequence. An uncertain effect blocks a replacement.
- **17.5** · The [distribution test](../distribution/package.integration.ts) unpacked the ZIP away from the checkout. Two Chrome sessions used one case with administrator and auditor controls. Stopping the service mid-run showed the offline warning. After restart both clients recovered the next confirmation. A successful outcome arrived with both clients closed. A delayed start could not undo it.
- The original [Windows handover rehearsal](../distribution/handover.integration.ts) interrupted first setup and resumed the same Docker project with a disposable Postgres database. The [updated launcher](#windows-build-for-the-round-trip) now detects an unavailable engine before creating a project. Two Chrome sessions used local HTTPS. An auditor could follow the invoice and could not restart the server. An administrator restarted it through the API. When Postgres stopped, both clients showed the outage and recovered on [service startup](shared-setup.md#unattended-startup). A missing settings key stopped a console restart. Restoring it recovered the encrypted setting. The chain verified through entry 22 against the local anchor file. Removing the test volume stopped startup without creating a replacement. See [ADR 0050](decisions/0050-unattended-startup.md).
- **Test environment.** These sessions shared one Windows host. The HTTPS proxy and certificate were temporary. DNS, certificate trust, a supervised host reboot and remote n8n access belong to the [later maintainer test](#after-the-roadmap).
- **17.6** · [Observe checks](../apps/server/test/workflows.test.ts) verified a harmless authenticated probe, two invoices across three executions, partial coverage, missing references, private fields, an incorrect reporter and token rotation. A network failure before delivery is visible in n8n. The [Settings checks](usability.md#workflow-setup-and-recovery--2026-12-13) cover the preview and access loss.
- **17.7** · An in-place upgrade kept the observed case. The guided test ledger accepted one entry at the threshold and one after a person approved a corrected revision. Rejection, timeout, policy denial, a repeated revision and an absent receipt produced no extra effect. A failed return check blocked new starts. A lost acknowledgement after a committed receipt recovered without another write. The [stock n8n rehearsal](../apps/console/test/workflow-n8n.integration.ts) imported four exports, ran the guided path and verified the published test webhook inside a disposable container with external networking disabled. It used a local HTTP fixture. The Postgres tests used the real action service and intercepted outbound HTTP. No second operator or remote installation was simulated as a participant.
- **Before any live rollout**, upgrade through [migration 043](../packages/db/migrations/043_workflows.sql), verify [reporting v2 and step claims v1](reference.md#external-run-reports), configure credentials and reconcile existing tickets before switching the bridge and workflows together. [ADR 0045](decisions/0045-external-step-claims.md) explains why historical attempts have no claim. The rehearsal used synthetic agents and executor responses.

## Earlier phases and rollout

The [development plan](development-plan.md) tracks acceptance tests and rollout limits. The console, approval and execution changes are available for synthetic review. Human validation and operational qualification remain open. The company trial has not started. See the [pilot runbook](pilot-runbook.md) before configuring any test integration.

| Phase | Outcome |
| --- | --- |
| [11 · Policy management](development-plan.md#phase-11--policy-management) | Check what an agent can do, change one setting and see the consequences before submitting. |
| [12 · Everyday work](development-plan.md#phase-12--everyday-work) | Find the next decision, understand a case and act on the right revision. |
| [13 · Merge integrity](development-plan.md#phase-13--merge-integrity) | Trace each merge to the exact PR, reviewed commit and independent checks. |
| [14 · Setup and operations](development-plan.md#phase-14--setup-and-operations) | Configure a project, investigate a problem and recover without navigating unrelated settings. |
| [15 · Company pilot](development-plan.md#phase-15--company-pilot) | Isolate jobs, verify identity and recovery, then measure a draft-PR trial. |
| [16 · Delivery and scale](development-plan.md#phase-16--delivery-and-scale) | Connect verified releases to cases and test capacity before expanding. |

### Approval identity

**15.2 · Engineering complete, 2026-12-14.** The company trial uses a [signed MFA gateway](pilot-runbook.md#identity-and-offboarding) and console decisions. The [tenant tests](../apps/server/test/tenant-isolation.test.ts) exercise a mapped subject, wrong tenant, disabled users, session invalidation, nonce reuse and rejection of chat linking. The organization's upstream provider and live recovery procedure still need qualification.

- [Migration 047](../packages/db/migrations/047_chat_ownership.sql) retires IDs entered in contact forms. Eligible users [prove control](reference.md#chat-ownership) with a signed private Slack or Teams reply and confirm in the originating session. [Server tests](../apps/server/test/chat-approvals.test.ts) cover concurrent replay, wrong channel, replacement, expiry, uniqueness, administrator removal, offboarding and decisions. [Browser checks](usability.md#approval-identity-and-staging--2026-12-14) used synthetic replies. No live chat integration was contacted.
- The [upgrade and restore rehearsal](../apps/server/test/recovery.integration.ts) migrated two populated tenants from 038 through 047. In each tenant, IDs entered through the old contact API resolved to the approver before upgrade. After upgrade, both Slack and Teams lookups returned no match while email preferences were preserved. Each tenant retained three cases, ten actions, four queued decisions, two verified anchors and one encrypted setting. The separate-machine installation and second-operator recovery pass remain pending.

### Staging recovery

**16.2 · Engineering complete, 2026-12-14.** The [staging drill](../apps/server/test/staging.drill.ts) used a real local Docker Engine, disposable offline HTTP services, synthetic accounts, a merged PR fixture and Postgres. The [connector](decisions/0057-docker-staging.md) is optional. [Operator instructions](pilot-runbook.md#docker-staging) describe provisioning and limits.

- A healthy candidate advanced through human approval, observed verification and the pinned CI delivery receipt. Another candidate returned HTTP 503. Docker reported unhealthy, delivery stayed blocked and a second approval linked recovery to a case incident. The original image returned to healthy. The case retained the merged PR, failed artifact, restored digest, approver, actions and incident. Both audit chains verified.
- The tests rejected a mismatched tenant or repository, a changed pair, the wrong digest, an auditor decision, CI-supplied deployment evidence, an unlinked incident and an incorrect fallback. [Browser checks](usability.md#approval-identity-and-staging--2026-12-14) showed the restored version and unchanged source. Production remains disabled. The target site's CI, traffic routing and provider permissions still require review.

### Isolated execution

**15.1 · Engineering complete, 2026-12-14.** [Migration 046](../packages/db/migrations/046_isolated_runs.sql) retains the deployment requirement and PR revision across the queue. [ADR 0055](decisions/0055-isolated-runs.md) covers the internal services, isolated checkout and transfer of a proposed commit.

- [Four Docker drills](pilot-runbook.md#rehearse-locally) passed using a digest-pinned local image, unprivileged user, synthetic runtime and no live provider credentials. The [connected drill](../apps/server/test/isolated-workflow.drill.ts) used a temporary internal bridge, the real MCP handler, a synthetic model, local Git and a fake GitHub API. Both jobs ran tests. Cross-case reads, a push to main, a non-draft request, a stale selection and reuse of a finished job's token failed.
- The coding checkout was gone before the test approver authorized the exact commit and draft PR. A second, read-only checkout proposed a verdict for the same SHA. [Git tests](../apps/server/test/github.test.ts) cover changed heads, ambiguous case PRs, corrupt bundles and role overrides. [Restart coverage](../apps/server/test/runs.test.ts) prevents falling back to the host. Offline jobs covered timeout, cancellation and removal.
- [Console checks](usability.md#isolated-jobs--2026-12-14) cover the model proxy and explicit PR selection. A separate regression caught reconnection during a pending workflow request. The console now checks access again when the earlier request finishes.
- The [upgrade rehearsal](../apps/server/test/recovery.integration.ts) restored two populated tenants from 038 through 046. Each retained four queued decisions, two verified anchors and one encrypted setting. The deployment's model endpoint, wrapper and egress controls still need independent validation.
- `npm run check` passed lint, type checking and 525 tests. All 108 Chrome checks and four isolation drills passed. The Windows ZIP checksum verified and 240 file comparisons matched the workspace, including migrations, console assets and the guide. The separate-machine installation remains deferred.

### Effect recovery

**15.5 · Engineering complete, 2026-12-14.** [Migration 045](../packages/db/migrations/045_effect_recovery.sql) records the connector, preserves the original attempt across recovery and extends the durable follow-up queue. [ADR 0054](decisions/0054-effect-recovery.md) lists the evidence accepted for each connector and the limits of automatic recovery.

- A [second server](../apps/server/test/effect-recovery.test.ts) exited while another connection owned the installation. The existing job stayed running and its audit history was unchanged. Losing a reply kept the same attempt ID. An identical approved copy could not repeat an unresolved write.
- Tests interrupted the final Postgres write after acceptance. A [filed retraction](../apps/server/test/mail-connector.test.ts), [tracked PR, verified GitHub comment](../apps/server/test/github.test.ts) and [policy activation](../apps/server/test/policy-changes.test.ts) supplied receipts. A copied marker, a Git push and an [arbitrary n8n request](../apps/server/test/n8n.test.ts) stayed unconfirmed. The [guided ledger](../apps/server/test/workflows.test.ts) required its own receipt or the stopped-workflow check.
- [Case controls](usability.md#provider-outcomes--2026-12-14) let administrators record evidence once. A failed action remains failed. A [stopped external step](../apps/server/test/external-claims.test.ts) can advance after verified absence only with a new revision. Uncertain and observed compensations block another undo.
- Local outages exercised approval email, Slack, Teams, pull request notices and artifact indexing. Only pending work retried. Five consecutive mail failures left a readiness warning. A failed one-shot n8n resume remained visible without a second dispatch.
- The [offline recovery test](../apps/server/test/recovery.integration.ts) restored two populated tenants from migration 038 through 045 with four queued decisions, one encrypted setting and two verified anchors each. These checks used synthetic data. Live provider behavior and the [later workstation rehearsal](#after-the-roadmap) remain unverified.
- `npm run check` passed lint, type checking and 520 tests. All 103 Chrome checks passed. The Windows ZIP checksum and packaged sources, migrations, console bundles and guide matched the build. No separate installation was performed.

### Data boundary

**15.4 · Engineering complete, 2026-12-14.** The [handling guide](data-handling.md) follows case content through storage, connectors, models, exports and recovery. [ADR 0053](decisions/0053-data-boundary.md) records the trade-off in using hashes for new audit events. Existing history is unchanged.

- [Synthetic cases](../apps/server/test/data-boundary.test.ts) exercised notes, verification, agent prompts, split output, diagnostics, proposals, edits, decisions, connector results, simulated effects, incidents and reports. The tests searched every tenant table for the prohibited markers and verified the audit chain. [Mail and issue tests](../apps/server/test/messages.test.ts) checked that filtering kept threading and duplicate detection intact.
- A project approver received 403 for tenant exports. A named administrator received JSON, HTML, PDF and Markdown with caching disabled. [Chrome checks](usability.md#integration-previews--2026-12-14) verified connection previews without sending credentials and displayed both old and new audit formats.
- The [offline rehearsal](../apps/server/test/recovery.integration.ts) rotated two tenants' encrypted settings, captured a fresh dump and restored it into disposable Postgres. Both settings decrypted with the new key and failed with the old one. The restored messages retained useful text, the prohibited markers were absent and both chains verified.

The stricter action checks, status-only live output and screenshot restriction apply to project-restricted tenants. Pattern checks cannot identify all private information. Approval of a live provider, retention windows and access to downloaded copies belong to the deployment owner. The [separate-machine checks](#after-the-roadmap) remain deferred.

### Project access

**15.3 · Engineering complete, 2026-12-14.** The [access matrix](pilot-runbook.md#authority) covers two synthetic repositories in one tenant. The deployment owner opts in with `TRIMTAB_PROJECT_ACCESS`. [Migration 044](../packages/db/migrations/044_project_access.sql) binds new project cases to a repository and records when a proposal needs two human approvals. Existing cases stay unbound. [ADR 0052](decisions/0052-project-access.md) describes the shared administrator and audit boundary.

- [Postgres, API and MCP tests](../apps/server/test/project-access.test.ts) verified scoped lists, individual resources, ticket reuse, proposals, edits, run requests and decisions. A single vote kept the action queued. Concurrent votes from the same person counted once. Revocation and amendments required fresh approval. Relaxing a deployment rule preserved the two votes required for outstanding work. A policy denial remained final. A sole remaining administrator could not activate a policy alone.
- [Console checks](usability.md#project-access--2026-12-14) verified repository selection and the wait for a second reviewer at phone and desktop widths in both themes.
- The [recovery rehearsal](../apps/server/test/recovery.integration.ts) upgraded both tenants from 038 through 044 in 2,464 ms including restore and cleanup. The restored chains matched their anchors through entries 31 and 32. The verification hash preserves the earlier backup format for unbound work and covers new approval votes. The [separate-machine and second-operator checks](#after-the-roadmap) remain deferred.

The pilot permits a limited set of repository operations and draft PRs. Keep unrelated workflows and projects needing independent administrators, policy or audit custody in separate tenants.

### Backup and recovery

**15.6 · Automated checks complete, 2026-12-13.** The [recovery test](../apps/server/test/recovery.integration.ts) ran the actual pre-Phase 17 code at `7873b50` against a disposable Postgres 17 database. There was no tagged release. The fixture used two tenants at migration 038, each with three cases, ten actions, four queued decisions, one policy version, one encrypted setting and two independently stored anchors.

After recovering copies of the key and anchor files to new paths, the local [restore and upgrade](installation.md#7-backups-and-checks) took 2,455 ms including container startup and removal. Migrations 039–043 applied in both tenant schemas. The restored chains matched all four anchors through entry **31** in `default` and **32** in `second`. Both settings decrypted. Decisions, policy versions and queues survived. An in-place upgrade of the disposable source applied the same migrations and a second pass applied none. No worker ran. This timing describes a small synthetic fixture.

The [failure tests](../apps/server/test/recovery.test.ts) and rehearsal cover active ownership, missing or incorrect keys, stale or conflicting anchors, missing history, corrupt archives and overwriting a backup. CI now runs the drill. Hosted CI, an upgrade from a tagged release when available and the [later operator check](#after-the-roadmap) remain separate evidence. See [ADR 0051](decisions/0051-offline-recovery.md).

### Evidence · 2026-12-12

- **11.1** · The [baseline](usability.md) mounted 118 rows for 100 rules. The overview mounts zero. Browser coverage includes deep links, Back, cancel, read-only source, history, restores and stale data.
- **11.2** · Postgres tests compare branch ratings with the evaluator, including current holds, custom targets and absent evidence. Checks leave usage, actions and audit untouched.
- **11.3** · Agent access, Policy, incident follow-ups and restoration share the same in-memory draft. Browser checks cover unsaved navigation, invalid YAML and a concurrent activation. Postgres rejects stale bases.
- **11.4–11.5** · Codec and browser checks cover a scoped mail exception, redundant changes, rule order, a daily spend limit and independent guardrail edits. Advanced YAML retains custom scanner definitions.
- **11.6** · Migration 032 and [ADR 0038](decisions/0038-policy-review-and-replay.md) document replay coverage. Postgres fixtures exercise changed paths, missing checks, exhausted limits and redaction. Solo and team routes are tested. Participant timing and independent usability observations are pending.
- **12.1–12.2** · Browser tests exercise Home, role-specific navigation, emergency control cancellation and a paused case with preserved search and filters. Case status tests cover stopped, active, finished, paused and waiting work. Postgres proves concurrent ticket reuse. Human case comprehension is pending.
- **12.3** · The Postgres regression first returned no revision after an amendment. [Migration 033 and ADR 0039](decisions/0039-action-revisions.md) bind decisions to revisions. Tests cover a superseded verdict and a fresh review after 500 intervening actions.
- **12.4–12.5** · The browser regression initially switched the selected mail recipient on refresh. Chrome now retains the exact revision and closes superseded decisions. Coverage includes four action types, read-only access, self-approval, a stopped run, rollback preview, event details and restart cancellation.
- **13.1–13.3** · With two PRs the old pipeline queued #43 for a review of #42. The regression now checks repository, number, base and head. [ADR 0040](decisions/0040-reviewed-merge-targets.md) records the deployment setting and the legacy trigger behavior. A local GitHub fixture exercises all four decision channels, automatic policy approval, untracked PRs, late reviews, changed heads, failed checks after approval and comment fallback. No live merge was performed.
- **13.4** · Browser fixtures exercise stale commits, failed checks, scope comparison, loading a patch and requesting changes. The independent usability study is still pending.

- **14.1–14.2** · Browser tests exercise local practice without sending a request, setup resumption, role filtering and the full bulk-change scope. Token rotation and managed role changes have service coverage. The complete setup and improvement journey with a new operator is pending.
- **14.3–14.4** · Missing required connectors hold work. Postgres and browser fixtures cover mode, event suppression, pipeline preview, unmatched conditions, disabled roles, ordered matches and active guideline versions. Editing a plan rule used to turn a string into a boolean and the API rejected the shipped merge proposal. Browser tests check the visual edit. The settings test saves the reference pipeline and reparses the stored YAML to compare every rule.
- **14.5** · The keyboard regression initially left focus behind the account confirmation. Native dialogs now keep other controls inert and return focus on cancellation. At both widths and in both themes Chrome saved personal contact preferences, cancelled a tenant-specific disable and an all-tenant restart, and surfaced a permission denial without showing credentials.
- **14.6** · Incident resolution leaves containment in place by default. Synthetic checks cover cancellation, incident follow-ups and breakers. The independent incident walkthrough remains open.
- **14.7** · Ten concurrent reads share a check. A simulated clock advance exposed a historical edit in disposable Postgres. Chrome follows report evidence into Audit and requests a manual check only on demand. See [ADR 0041](decisions/0041-operational-safety.md).
- **15.1** · A local, offline, digest-pinned container passed synthetic checkout, tests, draft metadata, timeout, cancellation and cleanup. An independent Git fixture verified no shared Git directory or origin. See the [subsequent connected rehearsal](#isolated-execution) for model access and commit transfer.
- **15.2–15.3** · A signed MFA fixture exercises tenant checks, nonce replay, disabled users, session invalidation, rejected chat mapping and mandatory independent policy review. See [ADR 0042](decisions/0042-pilot-boundaries.md), [ownership verification](#approval-identity) and the [subsequent project access tests](#project-access).
- **15.4–15.6** · Synthetic tests covered audit credential redaction, transactional rotation across two tenants, server exclusion, interrupted delivery, SMTP reconciliation, failed approval mail and readiness. The production dependency check identified two affected packages. Updating cross-spawn and minimatch within their existing ranges cleared the local audit. CI specifies dependency checks, inventory generation and the Chrome regression suite. See the subsequent [data boundary](#data-boundary), [effect recovery](#effect-recovery) and [backup checks](#backup-and-recovery).
- **15.7** · Both internal dogfooding and the authorized comparison are pending. Keep final merges on GitHub and all production work in the existing delivery system.
- **16.1–16.2** · A pinned CI credential can advance a single merged PR through ordered release events. Local n8n fixtures exercise staging promotion, approval, digest mismatch, a failed health check, rollback and a linked incident. The later [Docker staging drill](#staging-recovery) exercises a real version switch with direct health evidence.
- **16.3** · [Synthetic capacity profile](capacity.md) covers ten viewers, a long case and 100 queued actions. The console shares requests and loads history, logs, screenshots and editors on demand. Chrome transferred 130,307 bytes of JavaScript for Inbox versus 204,526 with both editors. Median approval-to-claim delay in five paired local bursts was 10 ms versus 81 ms. These measurements do not justify adding workers.

## Phase 0 – Foundation ✅ (2026-11-24)
- Monorepo, Docker Compose (Postgres), CI with lint, typecheck and tests.
- Domain model in `packages/core`: Action, Case, AuditEntry, risk tiers, action status transitions.
- Hash-chained audit log with a verification command (`trimtab audit verify`).
- **Done when:** an action can be created via the API, logged, and the chain verified.

Deviations from the original stack proposal:
- **npm workspaces instead of pnpm:** npm is enough at this size.
- **TypeScript 6.0 instead of 7:** typescript-eslint doesn't support 7 yet.
- **Plain SQL migrations instead of Drizzle:** Drizzle would be overkill for a handful of tables. Reconsider once the schema grows.
- **Agents and policies aren't tables yet:** `agentId` is a free identifier; the policy is a YAML file (since phase 1a).

## Phase 1a – Approval loop with console ✅ (2026-11-24)
- Policy v0 (`packages/policy`, `policies/default.yaml`): action type patterns → risk tier → allow, queue or deny; first match wins, a fallback covers the rest. The policy version (id plus source hash) is recorded with every decision.
- Every proposal is evaluated on arrival: `action.proposed` by the agent, `action.evaluated` by the policy engine, in one transaction.
- Approve and reject queued actions with an optional comment; recorded as `action.approved` / `action.rejected` with the human as actor.
- Web console (`apps/console`, React + Vite): inbox, cases with a timeline from the audit log, audit log with chain status, policy view. Served by the API server once built.
- `npm run demo:seed` plays three cases of the reference pipeline through the policy.
- **Done when:** a T2 action from the demo lands in the inbox, a human approves it in the console, and approval, policy version and approver are in the audit log while the chain stays intact.

Simplifications, to be replaced in phase 1b:
- **The operator is configured, not authenticated:** `TRIMTAB_OPERATOR` names the one human who decides in this instance. Without it, decisions are refused.
- **Policy rules match on the action type only.** Capabilities scoped to targets (e.g. `git.push` only to `agent/*`) and budgets come later.
- **Approved actions are not executed.** There are no connectors yet.

## Phase 1b – Identities, execution, MCP, anchoring

**Goal:** a real agent connects over MCP with its own credentials, proposes a T2 action, a logged-in approver approves it in the console, and only then is it executed. Every actor in the audit log is authenticated, and the log's latest hash is anchored outside the database.

**Done when:** Claude Code, configured with the Trimtab MCP endpoint and the `clarifier` token, sends a customer mail through the `mail_send` tool; it waits in the inbox; an approver logs in and approves it; the outbox shows the mail; the agent's `action_status` call reports it executed; `trimtab audit verify` reports the chain intact and matching the latest anchor.

Work packages, in this order (each ends with green CI and updated docs):

1. ✅ **Groundwork for handover.** Introduce the service layer (`ActionService`: propose, decide, execute) so REST, MCP, CLI and demo share one path. Split `app.ts` into route modules and the console's `views.tsx` into one file per view. No behavior change; the existing tests must pass unchanged.
2. ✅ **Agent identities** ([ADR 0004](decisions/0004-identities-and-authentication.md)). `agents` table, `trimtab agent add|list|pause|rotate`, bearer tokens stored as hashes. `POST /api/actions` takes the agent from the token; the `agentId` field goes away. Paused agents are refused. Console page listing agents and their status.
   As built: also `agent resume`; tokens are checked before the request body is parsed; the agent's status is checked again inside the proposal's transaction; agents that proposed actions before this change are adopted by migration 003 without a token (and without an audit entry, since only the application can extend the chain). Until package 3, agents are managed through the CLI only and those changes are recorded as `system:cli`.
3. ✅ **Human accounts and roles** ([ADR 0004](decisions/0004-identities-and-authentication.md)). `users` and `sessions` tables, `trimtab user add`, login page, `admin` / `approver` / `auditor` per route, audited logins. `TRIMTAB_OPERATOR` is removed.
   As built: roles are ordered (auditor ⊂ approver ⊂ admin); a CSRF header is required on state-changing requests from browsers; ten wrong passwords lock an account for 15 minutes; failed logins give one generic answer while the audit log records the reason; disabling a user or resetting a password ends their sessions; the last active admin can't be demoted or disabled. Agent and user management moved into the console for admins; the CLI keeps both for setup and recovery. New dependency: `@fastify/cookie`. `TRIMTAB_PASSWORD_HASH_COST` lowers the scrypt cost for tests only (never below 2^14).
4. ✅ **Executor and outbox** ([ADR 0006](decisions/0006-execution-and-outbox-connector.md)). Connector interface and catalog with input schemas per action type, executor loop, `executing` / `executed` / `failed` with results, simulated outbox connector, outbox page in the console. Proposals are validated against the catalog's schema.
   As built: `packages/connectors` holds the connector interface, the catalog (Ajv-validated JSON schemas per action type; unknown types and malformed proposals get a 400 naming every problem) and the simulated outbox connector for all action types of the reference pipeline. The executor runs inside the server process: kicked after every approval, plus a poll every 2 s; it claims actions with `FOR UPDATE SKIP LOCKED`, so several executors can run side by side; an execution that started more than 5 minutes ago without finishing is retried, and the outbox keeps one entry per action. Reads (`mail.read`) execute but leave no outbox entry. Every step is audited as `system:executor`. New dependency: `ajv` (already used by Fastify).
5. ✅ **MCP server** ([ADR 0005](decisions/0005-mcp-over-streamable-http.md)). `/mcp` over Streamable HTTP, token auth, typed tools from the catalog, `action_status` and `case_actions`, setup guide for Claude Code. An end-to-end test drives it with the SDK's MCP client.
   As built: stateless Streamable HTTP (one server and transport per request, JSON responses), so every request re-authenticates the token and pausing or rotating takes effect at once. Tool names replace dots with underscores (`mail_send`); each tool's description states what the current policy does with it. Tool results say in one sentence what happened and what to do next; refusals, policy rejections and failed executions are tool errors. When the policy approves an action on its own, the call waits up to 5 s for the executor and returns the result directly. `action_status` only shows the agent's own actions; `case_actions` shows a case's actions by all agents, without their payloads. Human sessions can't use `/mcp`. New dependency: `@modelcontextprotocol/sdk`. Setup guide: [docs/agents/claude-code.md](agents/claude-code.md).
6. ✅ **Capabilities and budgets in the policy.** Per agent: which action types it may propose, optional target constraints (e.g. `git.push` only to `agent/*`), and rate limits per hour. Anything not granted is denied with the reason. Extends [ADR 0003](decisions/0003-policy-as-yaml.md).
   As built ([ADR 0007](decisions/0007-capabilities-and-budgets.md)): `agents` and `budgets` sections in the policy; checks can only make a decision stricter and are recorded as `limitedBy`; budgets per hour or day, queue or deny, counted per agent without rejected proposals (a soft limit, see the ADR); over MCP an agent only sees the tools it is granted. The default policy grants each role of the reference pipeline what it needs. The policy package is split into types, patterns, parser and evaluator.
7. ✅ **Audit anchoring.** A job writes `{seq, hash, time}` of the latest entry to an anchor file outside the database at a fixed interval and on shutdown; `audit verify` also checks that the chain still reaches the latest anchor. Shown in the console's chain status.
   As built ([ADR 0008](decisions/0008-audit-anchoring.md)): anchors also at startup and on demand (admins); every anchor is checked, not just the latest, which also exposes a completely re-hashed log; a broken chain is never anchored; the anchor sink is a strategy with a file implementation (`TRIMTAB_ANCHOR_FILE`, `TRIMTAB_ANCHOR_MINUTES`). `buildApp`'s `runExecutor` became `runBackgroundJobs` (executor and anchoring).

**Phase 1b done ✅ (2026-11-24).** All seven work packages are done and tested. The done criterion was met with a real Claude Code (2.1.314) run headless as `clarifier` against `/mcp`, configured as in [docs/agents/claude-code.md](agents/claude-code.md): it opened a case and proposed a customer mail, which the tool result reported as waiting for approval (the agent did not retry); an admin approved it in the console with a comment; the executor put it in the outbox; in the resumed session the agent called `action_status` and reported the approver, the comment, the execution and that the result was simulated. `trimtab audit verify` then reported 47 entries intact and matching both anchors. Lessons from the run went into the guide: folder trust for `.claude/settings.json`, and passing the prompt through stdin on Windows PowerShell 5.1.

## Phase 2 – Reference pipeline end to end

**Goal:** Trimtab runs the [reference pipeline](concepts.md#reference-pipeline-customer-request--feature) on its own: a customer email starts a case, Trimtab starts the right agent for each step, agents work only through the gateway, and people decide where the policy says so, in the console or by replying to a notification email.

**Done when:** a real email to the test mailbox ends as a merged pull request in the demo app's repository and a reply to the customer; the case page shows every message, agent run, action, edit and approval; the audit log verifies intact against its anchors.

Prerequisites, decided before work package 1:
- **A test mailbox** with IMAP and SMTP access, used only for this (no personal mail).
- **A demo app** in its own GitHub repository, small and free of personal data, so agents can safely change it and the setup can be shown to others. A fine-grained token or GitHub App limited to that one repository.
- **Agent runs cost model usage.** One pass through the pipeline starts about five Claude Code runs; budgets (ADR 0007) cap runaway loops, and phase 3 adds cost limits.

Work packages, in this order (each ends with green CI and updated docs):

1. ✅ **Inbound mail and conversations** ([ADR 0009](decisions/0009-inbound-mail-and-conversations.md)). A mail watcher polls the test mailbox over IMAP and stores messages; a new mail opens a case, a reply is threaded into its case (by `In-Reply-To`/`References`, then by a case reference in the subject). Messages are part of the case page and readable by agents (`case_messages` tool). Tests run against a local IMAP/SMTP server in Docker (GreenMail), never against the real mailbox.
   As built: cases got a readable number (`TT-<n>`, migration 006); the watcher (`imapflow`, parsing with `mailparser`) flags imported mail with `\Seen` and a `$TrimtabImported` keyword, and the unique Message-ID makes a second import harmless, also under concurrency; HTML-only mail is reduced to text; attachments aren't stored yet. Configuration via `TRIMTAB_IMAP_*` and `TRIMTAB_MAIL_POLL_SECONDS`; off unless `TRIMTAB_IMAP_HOST` is set. `npm run db:up` became `npm run services:up` (Postgres and GreenMail); CI runs GreenMail too. Alongside: `@trimtab/core/domain` is a browser-safe entry point, so the console no longer mirrors domain logic, and ESLint enforces that it imports only types from the Node-only entry points.
2. ✅ **Mail connector.** `mail.send` and `mail.draft` for real over SMTP, replying in the customer's thread, with the case reference in the subject. Sent mail is stored as an outgoing message of the case. Connectors become configurable (simulated or real per action type), so the outbox stays available for demos without sending.
   As built: action type schemas moved out of the outbox into `action-types.ts`, the contract every connector of a type shares; `defaultCatalog(real)` lets real connectors take their types and the outbox simulate the rest. The execution context gives connectors the case (reference, conversation) and a way to file sent mail, never the database. Every connector result has a `summary` and, when simulated, `simulated: true`. The mail connector (`nodemailer`) answers the recipient's latest mail in the case unless `inReplyTo` names another; the Message-ID is derived from the action, so a retry recognises a mail it already sent (a crash between sending and filing can still send twice; SMTP offers no idempotency). Sent mail is audited as `message.sent` with a body hash. `TRIMTAB_SIMULATE_MAIL=true` keeps mail simulated for demos.
3. ✅ **Editing before approving** ([ADR 0011](decisions/0011-human-decisions-outside-the-console.md)). An approver can change a queued action's target or payload (e.g. fix the mail text) before approving. The edit is checked against the catalog, the policy rates the edited action again, and `action.amended` records the original, the edit and who made it. The agent sees the edit in `action_status`.
   As built: `POST /api/actions/:id/amend` (approvers) with `target` and/or `payload` and an optional comment; the action keeps the agent's original version from the first amendment on (migration 007) and stays queued. An amendment the policy would refuse (e.g. a target outside the agent's capabilities) is refused with the policy's reason; one that changes nothing is a 400. The console's action card has "Edit first", with To/Subject/Text for mail and JSON for other types, and shows who changed what, with the agent's version folded away. Over MCP the agent gets the amendment, both versions included.
4. ✅ **Notifications and approval by email reply** ([ADR 0011](decisions/0011-human-decisions-outside-the-console.md)). Users get an email address. Approvers are notified of queued actions by email; replying "approve" or "reject" (with an optional comment) decides, if the reply comes from the approver's address and carries the notification's one-time code. Only for T2; T3 needs the console.
   As built: users have `email` and `notifyByEmail` (migration 008), set on the account page or by admins; only active approvers and admins are notified. Notifications are system mail through the same SMTP settings, sent in the background after the proposal commits; `TRIMTAB_SIMULATE_MAIL` only affects agents' mail. Codes live in `approval_requests` as hashes, one per approver and action, valid 72 hours. The mail watcher hands each mail to the approval service first, then to the conversation. Decisions record `channel` (`console` or `email`) and, by mail, the reply's message id. T3 actions get a notice without a code. Deviation: the policy switch to turn email decisions off is not built yet (see the ADR). New setting: `TRIMTAB_PUBLIC_URL` for links in mails.
5. ✅ **GitHub connector** ([ADR 0013](decisions/0013-github-connector-and-pull-request-tracking.md)). `git.push` (from the agent's worktree, with Trimtab's credentials, never the agent's), `pr.open`, `pr.comment`, `pr.merge` against the demo repository through a token limited to it. Pull request events (merged, review comments) flow back into the case.
   As built: `git.push` names the exact commit (`payload.commit`, replacing the commit count), so later commits aren't pushed; it is pushed from Trimtab's working copy (`TRIMTAB_WORKSPACE_DIR`, one clone per repository until the agent runner creates worktrees) with the token in an environment-passed header, never forced, and is a no-op if the branch is already there. `pr.open` opens drafts by default and reuses an open pull request for the same head and base; `pr.comment` marks its comment so a retry finds it; `pr.merge` accepts an already merged pull request. Only repositories in `TRIMTAB_GITHUB_REPOS` are touched. Pull requests are tracked (migration 009) and polled (`TRIMTAB_GITHUB_POLL_SECONDS`) for comments, line comments, reviews, merge and close, each audited with a text hash; the case page shows them, and agents read them with `case_pull_requests`. The REST API is called with `fetch`, without a client library. Tests use a local bare repository and an in-process fake of the GitHub endpoints. Not done yet: a run against real GitHub, which needs the demo repository and a token (package 8).
6. ✅ **Agent runner** ([ADR 0010](decisions/0010-agent-runner-and-run-tokens.md)). Trimtab starts agents itself: Claude Code headless per role, with role instructions from the repository (`agents/roles/*.md`), the role's tools and permissions, and a token valid only for that run. The implementer gets its own git worktree of the demo repository. Every run is recorded on the case with its prompt, outcome and cost.
   As built: see the ADR's as-built section. Approvers start runs on the case page with a role and a task; Trimtab starts Claude Code with `--restricted`, the role's tools, a per-run token passed only in the environment, and a minimal environment without the server's secrets. Runs are queued in the database (migration 010), limited in number, time and cost, stoppable, and end with a recorded outcome in every case. Roles live in `agents/roles/*.md`; a reviewer agent was added to the demo agents. Tests drive the runner with a scripted launcher and Claude Code's command line with a fake executable; a real clarifier run read the customer's mail and proposed a follow-up question (4 turns, 0.08 USD). Known gap for package 8: `pr.open` opens drafts, and GitHub refuses to merge a draft; marking it ready needs GitHub's GraphQL API or a person.
7. ✅ **Pipeline engine** ([ADR 0012](decisions/0012-pipelines-as-event-rules.md)). `pipelines/customer-request.yaml` maps case events to agent runs: new mail → intake; ticket created → clarifier; customer reply → clarifier; spec approved → implementer; PR opened → reviewer; PR merged → intake (report back). The console shows each case's stage and lets an approver pause a case's pipeline.
   As built: see the ADR's as-built section. The engine reads the audit log past a cursor, so events need no emitters of their own; fired rules are stored as triggers (migration 011) that wait for the case's current run, are skipped with a reason, or start a run that names its rule. The reference pipeline has ten rules, including a clarifier rerun when a person rejects its mail, rework when a GitHub review requests changes, and release when a review approves. A real run without anyone starting it: a customer mail started intake, its ticket started the clarifier, which proposed the follow-up questions (3 runs, 0.17 USD in total, including one on a demo case). Deviation: "spec approved → implementer" fires when the planner's specification is recorded on the ticket; a team that wants a person to approve specifications rates `ticket.comment` T2 in the policy, and the rule then fires after the approval.
8. ✅ **End to end.** Demo app, real mailbox, a script that resets the demo, a recorded run meeting the done criterion, and a guide to reproduce it.
   As built: the demo app is a dependency-free workout log in the private repository `alexloosen/trimtab-demo-workouts`, tagged `demo-start`. `npm run demo:reset` empties the database `trimtab_demo` (created if missing; the reset refuses other names), registers the agents, creates an admin notified by mail, sets old anchors aside, clones the repository or returns it to its default branch, and closes the agents' pull requests and deletes their branches on GitHub (`--main` also forces `main` back to `demo-start`). `demo mail` and `demo inbox` write and read mail as the customer or approver; `.env.demo` (from `.env.demo.example`) holds the demo's settings. Guide: [docs/demo.md](demo.md). The run found and fixed four gaps: GitHub refuses to merge drafts, so approving `pr.merge` marks a draft ready (GraphQL); Trimtab's own pull request comments are now part of the conversation, marked, so release can read the reviewer agent's review; release fires once the watcher has seen that comment, not when it was posted; and relative working copy and run directories are resolved before git or the agent use them. Since nobody may approve their own pull request and Trimtab opens them with the owner's token, the reviewer agent's comment is the review in the demo, and the merge waits for a person in Trimtab. Deviation: customer mail goes through GreenMail instead of a real mailbox, as decided with the maintainer; IMAP and SMTP are the same, so a real one is configuration.

**Phase 2 done ✅ (2026-11-24).** All eight work packages are done and tested. The done criterion was met in a recorded run with Claude Code 2.1.314 against the real demo repository: a customer mail opened TT-1; the pipeline started intake (ticket), clarifier (questions to the customer, approved by replying to the notification mail), clarifier again on the customer's answer, planner (specification), implementer (commit, push and draft pull request from its own worktree), reviewer (review comment) and release (merge proposal), without anyone starting a run. An admin approved the merge in the console after reading the diff and the repository's green CI; Trimtab marked the draft ready and merged it, the watcher saw the merge, and intake drafted the report to the customer, which the admin edited and approved. The case page showed the conversation, eight runs with their rules, the pull request with its review and merge, every action with its decision, the edit and the timeline; `trimtab audit verify` reported 88 entries intact and matching both anchors. Eight runs, 59 turns, 0.86 USD. An earlier attempt of the same run had found the gaps listed under work package 8; it was reset and repeated after the fixes.

## Phase 3 – Damage control

**Goal:** when an agent goes wrong, the damage stays small and is undone where possible: people can stop any scope at once, Trimtab stops abnormal behavior on its own and says so, no budget can be outrun, and reversible actions are actually reversed.

**Done when:** a deliberately broken agent that drafts mails in a loop is stopped automatically (its run ends, its held actions don't execute), an incident is opened that shows what happened, and after resolving it a person rolls the case back: the drafts are deleted, and what can't be undone is listed. The audit log verifies intact.

No new prerequisites: everything runs against the demo setup of phase 2.

Work packages, in this order (each ends with green CI and updated docs):

1. ✅ **Kill switches** ([ADR 0014](decisions/0014-kill-switches.md)). Pausing an agent also stops its runs and holds its approved actions; the pipeline as a whole can be paused; a global halt stops all runs and execution and queues what the policy would allow. Switch state in the database, a reason with every switch, a banner in the console, `trimtab halt` / `resume` in the CLI.
   As built: a `switches` table (migration 013) for `halt` and `pipeline`, and the pause reason on agents; every flip is audited as `switch.engaged` / `switch.released` or `agent.paused` with its reason, and flipping a switch to the state it is in is a conflict. The executor only claims actions of active agents and nothing while halted; a halt turns `allow` into `queue` inside the proposal's transaction (`limitedBy: halt`); the runner starts nothing while halted and stops runs per agent or all of them; the pipeline engine skips triggers while halted or paused. Pausing agents moved from AgentService into a SwitchService, so no caller can pause an agent without stopping its runs. Approvers may now pause and resume agents (before: admins only). The console shows a banner for an engaged switch and buttons in the top bar; reasons are asked for with the browser's prompt.
2. ✅ **Incidents** (minimal, [ADR 0015](decisions/0015-circuit-breakers-and-incidents.md)). An incident record with trigger, agent, cases, matching actions, the switch it flipped and a status; opened by hand or by a breaker. Console: an incidents page with a count in the navigation, resolving with a note and resuming what was paused. The postmortem flow is phase 4.
   As built: migration 014 (incidents numbered `INC-<n>`, links to cases, actions and runs, notes). Status `open` → `contained` → `resolved`; an incident that flipped a switch starts contained. Opening by hand can pause the named agent at once, with the title as the reason. Resolving needs a resolution and can release the switch the incident flipped; lifting a halt that way needs an admin, like lifting it directly. Notes and resolutions live in the database, the audit log keeps hashes (`incident.opened`, `incident.noted`, `incident.contained`, `incident.resolved`). Console: Incidents in the navigation with the number of unresolved ones, a list with a form to open one, and a page per incident.
3. ✅ **Circuit breakers** ([ADR 0015](decisions/0015-circuit-breakers-and-incidents.md)). `breakers:` in the policy with `repeat`, `rejections`, `failures` and `cost` conditions, watched from the audit log; `repeat` checked inside the proposal's transaction so the tripping action is held. A trip flips the named switch and opens an incident. `trimtab policy check` validates the rules.
   As built: `breakers:` in the policy with `repeat` (count, minutes), `rejections` (count of the last `of`), `failures` (count in a row) and `cost` (usd, minutes), an optional type `match` and `pause: agent | pipeline | halt`; the default policy ships one of each. `repeat` compares type, target and payload as jsonb inside the proposal's transaction, under a per-agent advisory lock, and holds the tripping action (`limitedBy: breaker`); the proposal returns once the agent is paused. The others read the audit log past a cursor (the pipeline's cursor table became `audit_cursors`, migration 015) and check on each rejection, failed execution and finished run. A trip pauses the scope through the kill switches and opens an incident by `system:breaker` with the evidence linked and the policy version recorded; a scope that is stopped already is not tripped again. The Policy page lists the breakers. Tests run without the default breakers, except breakers.test.ts, so that tests proposing the same sample action stay independent.
4. ✅ **Hard budgets** ([ADR 0016](decisions/0016-hard-budgets.md)). Action budgets counted in the proposal's transaction under a per-agent lock; cost budgets (`usd`) per agent and per period, checked before a run starts and passed on as Claude Code's limit; a pipeline's daily cost limit that pauses it and opens an incident.
   As built: see the ADR's as-built section. `proposeAction` now takes a rating function and counts the agent's usage after taking its lock, so the policy rates with what was really there; concurrent proposals are serialized per agent. Cost budgets are a separate list in the parsed policy; runs that would start over budget are refused with the budget's reason (a pipeline trigger is skipped with it), and the Policy page lists cost budgets with the action budgets.
5. ✅ **Compensations and rollback** ([ADR 0017](decisions/0017-compensations-and-rollback.md)). `compensate()` for the GitHub, mail and outbox connectors from what the execution recorded; undo as `<type>.undo` actions through the policy; rollback per case from the case page; T1 requires a compensation. The agent's `compensation` field becomes a suggestion.
   As built: see the ADR's as-built section. Undo actions are proposed by Trimtab's own agent `trimtab` (registered on first use, with an audit entry), which the default policy grants `**.undo` at T1; the person who asked is recorded with the action (`requested_by`, migration 017) and as the actor of `action.proposed`. Since undo actions belong to `trimtab`, they run while the original agent is paused. The executor calls `compensate` with the original action; GitHub pushes are reverted under a lease (`--force-with-lease`), so commits pushed on top since make the undo fail rather than vanish. `GET /catalog` says per type whether it can be undone, and action cards say so instead of showing the agent's note as a promise.
6. ✅ **End to end.** A broken role in the demo that drafts the same mail in a loop; the recorded run meeting the done criterion; the guide extended by a "when things go wrong" part.
   As built: the broken role (`agents/drills/clarifier.md`) waits for a confirmation word Trimtab never returns. Claude Code recognized the mismatch in two attempts and saved the draft once, which speaks for the model but makes a poor drill, so the drill runs `agents/drills/looping-agent.ts`: a script that behaves like an agent believing those instructions, started by the runner in Claude Code's place (`TRIMTAB_CLAUDE_COMMAND`, new `TRIMTAB_CLAUDE_COMMAND_ARGS`) with a run token over MCP. `demo inbox` reads other mailboxes (`--mailbox Drafts`). Guide: [docs/demo.md](demo.md#when-things-go-wrong-the-damage-control-drill).

**Phase 3 done ✅ (2026-11-24).** All six work packages are done and tested. The done criterion was met in a recorded drill against the demo setup (real GitHub repository, GreenMail): a customer mail opened TT-1; an approver started the broken clarifier; it saved the same draft twice (T1, executed), and the third identical proposal tripped the breaker `same-action-again`, which held that draft, paused the agent, ended its run (`cancelled`, by the breaker) and opened INC-1 with the case and the three drafts linked. No agent process was left behind. An admin noted the cause and resolved the incident without resuming the agent, rolled the case back from its page (Trimtab's agent undid both drafts while `clarifier` stayed paused; both were gone from the Drafts folder) and rejected the held third draft. `trimtab audit verify` reported 40 entries intact and matching both anchors. The case held nothing irreversible, so the rollback's list of what can't be undone stayed empty; that path is covered by tests.

## Phase 4 – Incidents and trust ramp

**Goal:** the policy learns from what happens, and people stay in charge of how. Changing the policy is itself an action that a second person approves and that takes effect without a restart. Trimtab notices when people keep approving the same kind of action unchanged and proposes letting it through. After an incident, a postmortem records what happened and proposes the policy change that prevents a repeat.

**Done when:** in the demo, an admin approves the clarifier's follow-up mails unchanged until Trimtab proposes letting them through, with that track record as evidence. A second admin approves the proposal, and the next follow-up mail goes out without waiting. The phase 3 drill is then run again: its incident gets a postmortem, and the postmortem proposes a stricter policy, which the other admin approves. Every decision in the audit log names the policy version it was made under: before the downgrade, after it, and after the tightening. The proposer of a policy change could not approve it themselves. The log verifies intact.

No new prerequisites: everything runs against the demo setup, with a second admin account added by the demo reset.

Work packages, in this order (each ends with green CI and updated docs):

1. ✅ **Policy versions in the database.** Covered by an ADR that amends [ADR 0003](decisions/0003-policy-as-yaml.md).
   - Storage: the policy stays YAML, but the active version and its history move into a `policy_versions` table, with source, version, who activated it and why.
   - Seeding: the file seeds the first version.
   - File drift: if the file later differs from the active version, the server says so and keeps the active version. `trimtab policy propose <file>` turns the file into a change, and `trimtab policy export` writes the active version back out.
   - Services: they read the policy through a holder instead of keeping the instance they were built with. A proposal rates with the version that is active inside its transaction, so a change never splits a decision. Other server processes pick changes up through `LISTEN`/`NOTIFY`.
   - Console: the Policy page shows the history and the difference between versions.
   - Scope: no change in behavior yet.
   - As built ([ADR 0018](decisions/0018-policy-versions-in-the-database.md)):
     - Seeding: the first start activates the file as `system:server`.
     - CLI: `trimtab policy activate --reason` activates the file as `system:cli`, for setup and recovery. `policy status`, `history` and `export` complete it. `policy propose` moves to package 2, since it creates the action.
     - Consistency: proposals read the active version inside their transaction under a shared advisory lock, and activation takes it exclusively. Activation names the version it replaces and fails with a conflict if that's no longer the active one.
     - Deviation: no `LISTEN`/`NOTIFY`. Every process reads the active version's number per use (one indexed query), which is simpler and just as current.
     - Console: the line diff is a small function in `@trimtab/core/domain`, which package 2 reuses for proposals.
2. ✅ **Policy changes as T3 actions.**
   - The action: `policy.change`, with the new source, the version it replaces and a summary. People propose it from the Policy page through Trimtab's own agent, with the requester recorded, as with undo.
   - Execution: a policy connector validates the new source and activates it. If the active version has changed since the proposal, the change fails rather than overwriting someone else's.
   - Four-eyes: whoever requested a T3 action can't approve it. This holds in the console and by mail, where T3 already needs the console.
   - Guard: a policy that would let `policy.change` through below T3, or approve it without a person, is refused. The policy can't lower the bar for changing itself.
   - Reverting: a policy change isn't undoable; reverting means proposing the previous version again.
   - As built ([ADR 0019](decisions/0019-policy-changes-as-actions.md)):
     - Cases: each change opens a case of its own (source `policy`), since every action belongs to a case.
     - Who proposes: admins, on the Policy page (an editor with a live diff) or with `trimtab policy propose --reason`.
     - Four eyes: they apply to every T3 action. Besides the requester, whoever amended the action can't approve it. Actions Trimtab proposes for a person can't be amended.
     - Execution: versions record the action that activated them (migration 019), so the history shows who proposed and who approved, and a retried execution doesn't activate twice.
     - The guard: `assertGuardsItsOwnChange` in `packages/policy` also runs on `policy check` and `policy activate`.
     - Action cards: they show a change as a diff against the version it replaces.
3. ✅ **Rules for one agent or target.**
   - Matching: a rule can name an `agent` and target patterns besides the action type, so "the clarifier's mail to a case's customer" can be rated differently from mail in general. First match still wins.
   - Validation: `trimtab policy check` warns about rules hidden behind earlier ones.
   - ADRs: [ADR 0003](decisions/0003-policy-as-yaml.md) and [ADR 0007](decisions/0007-capabilities-and-budgets.md) are extended.
   - As built:
     - Syntax: `agent` names one agent id; `target` maps fields to value patterns, as in capabilities.
     - Proposals without an agent: a rule for one agent never applies to a proposal rated without one.
     - Audit log: evaluations record the rule with its scope, e.g. `mail.send (agent clarifier, to *@example.com)`.
     - MCP: tool descriptions are rated for the calling agent, so rules for it show there. Rules for some targets don't, since a tool has no target yet.
     - Shadowed rules: the check reports a rule only when an earlier one surely covers it (same pattern, `**`, or a pattern matching a literal type; the same agent or any; no further target constraint). Overlaps it can't tell are left alone. `policy check` and `policy propose` print the warnings.
     - Console: the Policy page has a "For" column.
4. ✅ **Track record and trust ramp.** Covered by a new ADR.
   - Statistics: kept per agent and action type since the rule that rates them last changed. They count approved unchanged, amended, rejected, failed, undone, and involved in an incident.
   - Policy section: a new `trustRamp` section names which rules may be ramped (never T3) and after how many clean approvals in a row.
   - Proposals: when a streak is reached, Trimtab proposes a `policy.change` with a rule for that agent that lets the type through. The track record and the approved actions are its evidence.
   - What breaks a streak: an amendment, rejection, undo or incident restarts it. A rejected proposal comes back only after a new streak.
   - Console: a track-record page per agent, and the evidence on the proposal's card.
   - As built ([ADR 0020](decisions/0020-track-record-and-trust-ramp.md)):
     - Track record: computed from the decided actions, not stored. It counts only actions a person decided.
     - Since when: the streak restarts after a refused proposal. "Since the rule last changed" was dropped: once the rule lets the actions through, people no longer decide them, so nothing new is counted anyway.
     - What earns trust: only an action a rule sends to a person, never T3 and never one held by a budget, halt or breaker.
     - The proposal: `system:trust-ramp` proposes it through the policy change service. The new rule is inserted as text above the rule it overrides, so the diff shows only that rule; the line diff now keeps an inserted block together.
     - Not built: the ramp scopes the rule to the agent, not to targets, and it doesn't withdraw trust on its own. Taking trust back is a policy change.
     - Default policy: customer mail earns trust after ten clean approvals.
5. ✅ **Postmortems.**
   - Status: incidents go on from `resolved` to `reviewed` once their postmortem is written.
   - Template: summary, impact, timeline, cause, what helped, what didn't, and follow-ups. The timeline is drafted from the audit entries of the incident's cases, actions and runs.
   - Policy changes: a follow-up can be a policy change, drafted on the incident page and linked to the incident.
   - Hashing: the postmortem's text is hashed into the audit log like notes.
   - Export: the postmortem exports as Markdown.
   - As built:
     - Storage: migration 020 holds the postmortem (written once, by approvers).
     - The draft: the incident's summary, its notes as the cause, its resolution as the first follow-up, and a timeline of every audit entry on its cases, actions and runs and the incident itself, with action types and decisions.
     - Required: summary and cause.
     - Audit log: `incident.reviewed` keeps the hash, and a reviewed incident no longer counts as unresolved.
     - Policy changes: admins propose them on the incident page at any stage, with the same editor as the Policy page. Each goes on a case of its own, linked to the incident (`incident.linked`), and another person approves it as usual.
     - Export: `GET /incidents/:id/postmortem.md`.
6. ✅ **End to end.**
   - Demo setup: the trust ramp in the demo policy and a second admin.
   - Recorded run: a run meeting the done criterion.
   - Guide: a part of the guide on the ramp and the postmortem.
   - As built:
     - Admins: the demo reset creates `admin` and `admin2`.
     - No separate demo policy: the demo's first step lowers the ramp from ten to three approvals through a policy change in the console, which also shows four eyes at work.
     - Guide: [docs/demo.md](demo.md#learning-from-it-the-trust-ramp-and-a-postmortem).
     - Also fixed: the drill's command line in the guide had lost its backslashes.

**Phase 4 done ✅ (2026-11-25).** All six work packages are done and tested. The done criterion was met in a recorded run against the demo setup (Claude Code 2.1.314, GreenMail, the real demo repository):

1. **Lowering the bar for the demo.** `admin` proposed, on the Policy page, to let three clean approvals earn trust instead of ten. The console disabled Approve for them, and the API refused their approval ("needs a second person"). `admin2` approved it, and version 2 applied without a restart.
2. **Earning trust.** Three vague customer mails led to three intake runs and three clarifier follow-ups. `admin` approved the follow-ups unchanged.
3. **The proposal.** With the third approval, the trust ramp proposed a change. Its diff showed only the new rule for clarifier's `mail.send`, with the three approvals as evidence. `admin2` approved it as version 3.
4. **Trust in action.** A fourth request's follow-up was sent at once under version 3 (`mail.send (agent clarifier)`), and it reached the customer's mailbox.
5. **The drill.** The server was restarted for the drill; the policy stayed at version 3. The looping agent was stopped by `same-action-again` at the third draft: the draft was held, the agent paused, the run cancelled, and INC-1 opened.
6. **The postmortem.** `admin` resolved INC-1 without resuming the agent and wrote the postmortem from the draft; the incident became reviewed. From the incident page, `admin` proposed tripping the breaker at the second repeat. The change was linked to INC-1, and `admin2` approved it as version 4.
7. **Clean-up.** The rollback's two undo actions were rated under version 4, and the held draft was rejected.

Audit log: `trimtab audit verify` reported 154 entries intact and matching all three anchors. The evaluations name the four versions in turn: 1 for the first change, 2 for the approvals, 3 for the trusted mail and the drill, 4 for the rollback. Nine agent runs cost 0.53 USD.

## Phase 5 – Evidence and multi-tenancy

**Goal:** one installation of Trimtab serves several organizations or teams, each with its own agents, people, policy and audit log. It can take over an agent pipeline it didn't build. For each tenant it produces evidence an auditor can check against the audit log.

**Done when:**
- **A second tenant:** an existing agent pipeline, driven by n8n and built without Trimtab, runs as a second tenant next to the demo. Its external effects (ticket comments, moves, pull requests) go through Trimtab as actions, rated by its own policy and approved by its own people where that policy says so.
- **Isolation:** neither tenant's people, agents or tokens can see or touch the other's cases, actions, incidents, policy or audit log. A test covers every route for this.
- **Reports:** each tenant gets a report for a period, as HTML and PDF. It covers its agents and what they may do, its policy versions with who proposed and approved them, how decisions went per tier and type, its incidents with their postmortems, and its audit log's integrity against its anchors. The figures can be traced back to audit entries, and the report names the head hash it was built from.
- **Integrity:** both tenants' audit logs verify intact.

Prerequisites, decided with the maintainer before the package that needs them:
- **The existing pipeline (before package 4):** which pipeline it is, and against what it runs in the recorded run. Its real ticket board and repository serve a team, so the run should use a test list and a test branch or repository, never the team's live board.
- **n8n (before package 4):** the n8n instance the pipeline already uses, reachable from Trimtab. Its credentials (ticket system, GitHub) stay in n8n; Trimtab only calls webhooks and receives callbacks.
- **Public docs:** they keep calling the second test bed "an existing agent pipeline", without its name.

Work packages, in this order (each ends with green CI and updated docs):

1. ✅ **Tenants in the data model.** Covered by a new ADR.
   - Schema: a `tenants` table, and a tenant on every table that holds a tenant's data.
   - Existing data: it moves into a tenant `default`, so a single-tenant installation keeps working unchanged.
   - Scoping: stores take the tenant as a required argument, so no query can forget it. Whether Postgres row-level security backs this up is decided in the ADR.
   - Audit log: one hash chain and one anchor file per tenant, so a tenant's auditor verifies their own log without seeing anyone else's.
   - CLI: `trimtab tenant add` / `list`.
   - Scope: no other visible change yet.
   - As built ([ADR 0021](decisions/0021-tenants-as-schemas.md)):
     - Deviation: a Postgres schema per tenant instead of a tenant column. A tenant's pool works in its schema only, so stores stay unchanged and no query can reach another tenant by forgetting a filter. Row-level security isn't needed.
     - The default tenant keeps `public`. The tenant list lives in the shared schema `trimtab`.
     - Advisory locks include the schema.
     - Anchors: one file per tenant beside the configured one.
     - CLI: `--tenant <id>` works on every command.
2. ✅ **People and agents per tenant.**
   - Agents and their tokens: they belong to one tenant; a token identifies the tenant.
   - People: they have a membership with a role per tenant, so one person can approve in one tenant and only read in another. A session carries the tenant it works in, and the console gets a tenant switcher.
   - Isolation: MCP, REST, mail approvals and notifications all stay within the tenant. A test calls every route as someone from the other tenant.
   - Installation admins: creating tenants and their first admin stays a CLI task.
   - As built ([ADR 0022](decisions/0022-people-and-agents-per-tenant.md)):
     - Deviation: a person has an account per tenant instead of one account with memberships, so role changes stay in that tenant's own audit log.
     - Tokens of other tenants name their tenant (`tt_acme.<random>`). Browsers send `x-trimtab-tenant` and hold one session cookie per tenant; the switcher lists the tenants the browser is logged in to. Logging in to an unknown tenant gets the same answer as a wrong password.
     - Other tenants run simulated, without runner, pipeline or mail, until package 3 configures them.
     - `tenant add` activates the policy file as the tenant's first policy.
     - Also fixed: on phones, the sidebar's footer (account, logout, now the tenant) was hidden; it is a row under the navigation now.
3. ✅ **Configuration per tenant.**
   - What's per tenant: policy (versions and changes), pipeline, roles, connectors, mailbox and budgets.
   - Where it's described: one file per tenant (`tenants/<id>.yaml`) names its settings. Secrets are referenced by the name of an environment variable, never written into the file.
   - The default tenant: it keeps today's environment variables, so existing setups need no file.
   - Background jobs: the mail watcher, pull request watcher, pipeline engine, breakers and runner work per tenant.
   - As built ([ADR 0023](decisions/0023-configuration-per-tenant.md)):
     - The file's keys: the tenant file uses the names of the environment settings, so the validation and the documentation are the same.
     - What a tenant gets: installation settings come from the environment, nothing tenant-specific is inherited. Secrets must be `${VARIABLE}` references.
     - Budgets: they stay in each tenant's policy, where they already were.
     - How it's built: one setup per tenant; `buildApp` builds and runs every tenant the same way.
     - CLI: commands with `--tenant` use that tenant's file.
     - Checked live: two tenants with their own GreenMail mailboxes; each one's mail opened a case in that tenant only.
4. ✅ **n8n connector.** Covered by a new ADR.
   - Action types: a tenant can declare its own types in its configuration, with their target and payload schemas, so an external pipeline's effects (e.g. `ticket.move`, `ticket.tag`) are rated and validated like built-in ones.
   - Execution: the n8n connector carries them out by calling a webhook per type. The call is signed, and the action's id serves as idempotency key. An optional undo webhook makes a type undoable (ADR 0017).
   - Inbound: the pipeline proposes over REST or MCP with its agent token, instead of acting itself.
   - Waiting: n8n can wait for a decision without polling. Trimtab calls a resume URL that the workflow passes with the proposal once the action is decided and carried out.
   - Tests: a fake n8n.
   - As built ([ADR 0024](decisions/0024-n8n-connector.md)):
     - Declaring types: they go in a file `TRIMTAB_N8N_FILE` names (`tenants/example.n8n.yaml.example`), with schemas, a webhook and an optional undo webhook each. The shared secret is a `${VARIABLE}` reference.
     - The calls: signed as `x-trimtab-signature: sha256=<hmac>`; a non-2xx answer fails the action with n8n's answer.
     - Callbacks: `callbackUrl` must be on the tenant's own n8n. It is stored (migration 021) but left out of API answers. The `CallbackService` reports each refused, rejected, executed or failed action once, reading the audit log past a cursor.
     - Proposals come in over REST; MCP doesn't take a callback URL.
5. ✅ **Reports.** Covered by a new ADR, which also decides the PDF route.
   - Contents: a report per tenant and period with its agent inventory (capabilities, budgets, status) and its policy versions with proposer and approver. It also has decision statistics per tier and type (automatic, approved unchanged, amended, rejected, time to decision), incidents with postmortems, breaker trips and budget stops, and audit log integrity (entries, head hash, anchors checked).
   - Formats: HTML made for printing, and the same report as PDF.
   - Traceability: every figure names the audit entries it counts. Generating a report is itself audited (`report.generated`, with the report's hash).
   - Console and API: an auditor generates reports from both.
   - As built ([ADR 0025](decisions/0025-evidence-reports.md)):
     - Source: the report is computed from the audit log up to the head at that moment, plus the current inventory.
     - Traceability: figures carry their audit sequence numbers, and the printed report traces them in a last section.
     - Formats: `GET /api/reports?from&to&format=json|html|pdf`; the PDF comes from pdfkit 0.20.2, a new dependency.
     - The console's Reports page fetches the files itself, so the tenant header goes along, and shows the HTML in a sandboxed frame.
6. ✅ **End to end.**
   - Setup: the existing pipeline becomes the second tenant. Its workflows propose through Trimtab instead of writing to the ticket system and GitHub themselves. These changes are made in that pipeline's own repository.
   - Recorded run: one real ticket goes through the pipeline under Trimtab's governance while the demo tenant keeps running.
   - Checks: reports for both tenants, and the isolation check.
   - Guide: setting up a second tenant and attaching an n8n pipeline.
   - As built:
     - Scope, decided with the maintainer: the pipeline's feature request triage, on a test list. The team's live workflows were left alone; a copy proposes through Trimtab.
     - Moves: the copy moves nothing, since accepted tickets in the live lists would be picked up for implementation.
     - Effects: comment, tag and assignment form one action type, `clickup.triage`, because a person decides a triage result as a whole. The lock tag stays the workflow's own bookkeeping.
     - Webhook token: the n8n connector got an optional `token` (`x-trimtab-token`) for n8n's built-in webhook authentication, which can't check signatures.
     - Found and fixed: the CLI built a tenant's services without their tenant, so its tokens lacked the tenant's name (`servicesForTenant`).
     - Guide: [docs/pipeline.md](pipeline.md).

**Phase 5 done ✅ (2026-11-25).** All six work packages are done and tested. The done criterion was met in a recorded run on the demo installation, with the default tenant (the demo, from phase 4) and the tenant `pipeline`:

1. **The second tenant:** an existing agent pipeline on n8n, built without Trimtab, with its own policy file, n8n file and agent `triage`.
2. **A ticket through the pipeline:** a test ticket in a test list started the copied triage workflow. The pipeline's bridge ran the real agent review against the game's repository, and the workflow proposed the result to Trimtab as `clickup.triage` (T2) and waited.
3. **The decision:** the pipeline tenant's admin approved it in the console. Trimtab called the executor workflow, which wrote comment, tag and assignment on the ticket with the pipeline's own ClickUp credentials. Trimtab then called the waiting workflow back, which removed its lock tag and ended successfully.
4. **Isolation:** each tenant's auditor saw only that tenant's cases (the demo's eight, the pipeline's one); the isolation test covers every route.
5. **Reports:** both tenants' reports were made as HTML and PDF. The pipeline's counted the triage as proposed (#7), waited (#8) and approved unchanged (#10), decided in 0.7 minutes.
6. **Integrity:** `audit verify` reported both logs intact, the default tenant's with 164 entries and 4 anchors, the pipeline's with 21 entries and 2 anchors.

## Phase 6 – On-premises kit

**Goal:** a team installs Trimtab on its own server and runs its existing pipeline under it in daily work, not as a test copy.

Work packages:

1. ✅ **What a first real installation needs** (2026-11-25). Going through a whole existing n8n pipeline (triage, implementation, revisions), not just its triage, found three gaps:
   - **One ticket, one case** ([ADR 0026](decisions/0026-cases-for-things-in-other-systems.md)): cases take an external reference and a link; opening with a known reference returns that case. A ticket's triage, pull request and revisions now share a case, and the case links to the ticket.
   - **A mailbox for approvals only:** `TRIMTAB_MAIL_CASES=off` takes only replies to notifications and leaves other mail unread, so a team's bot mailbox can serve approvals by mail.
   - **Readable actions:** an action type a tenant declares itself is shown field by field in notification mails and the console, with text as written, not as JSON with escaped line breaks.
   - Guide: [docs/installation.md](installation.md) for the server, [docs/pipeline.md](pipeline.md) for the pipeline.
2. **A recorded installation.** The existing pipeline runs under an installation set up by the guide, on its real board and repository, with the maintainer's go-ahead. Lessons go back into the guides.
3. Jira and GitLab connectors.
4. Policy templates for common requirements (GDPR, works council co-determination).
5. ✅ **Undo every step, and link its commits** (2026-11-27, from the maintainer's feedback that undoing only covered what is easy by hand). [ADR 0027](decisions/0027-undo-every-step-and-link-its-commits.md): a merge is answered with a revert commit on its base branch, a sent mail with a retraction the person writes, a policy change by activating the version before it again; reads have nothing to undo. Connectors declare per type how they undo it and whether that restores or only answers; only restoring counts as reversible for the policy. A case rolls back as a whole or to before one step. Pushes, merges and reverts record their commits, which the timeline and the undo list link to GitHub. As built: undo methods replace `undoableTypes` on the connector interface; `compensate` also gets the undo action (for the retraction's text and the idempotency of counter-actions); `POST /api/cases/:id/rollback` takes `from` and `payload`; the shipped policy rates `mail.send.undo` and `pr.merge.undo` T2 and `policy.change.undo` T3, and the policy guard requires the latter. Policies activated before this keep rating counter-actions as `**.undo`, usually T1, until a policy change adds the rules; undoing a policy change is refused until then. n8n types may set `readOnly`, `undoHow` and `undoRestores` and report `commits`.
6. ✅ **Agents on Claude Code, Codex CLI or Gemini CLI** (2026-11-27). [ADR 0028](decisions/0028-runtimes-and-models-per-role.md): `TRIMTAB_RUNNER` lists the runtimes a server has; a role file may name its runtime and model, and an admin assigns each role a runtime and model on the Agents page (audited as `agent.assigned`, migration 023). Runs record runtime, model and tokens. As of 2026-12-13, supported Codex models use published standard rates for input, cached input and output automatically. Manual rates take precedence. Cost budgets still require prices for unlisted models on runtimes that only report tokens. As built: `ClaudeCodeLauncher`, `CodexLauncher` and `GeminiLauncher` share one process helper (`runner/agent-process.ts`); they are tested against a stand-in program, not yet against the real Codex and Gemini CLIs, which is the first thing to do on a server that has them.
7. ✅ **Usable without reading the server's files** (2026-12-01, from the maintainer's feedback that the n8n connection and the configuration were invisible in Trimtab). [ADR 0029](decisions/0029-setup-page-and-models-to-choose-from.md): a **Setup** page lists each connector with what it reaches and its action types (schema, route such as the n8n webhook, undo, what the policy does, who may propose it), and each area of the configuration with its state and the settings that change it; admins test a connection there (n8n health, SMTP login, GitHub push access). Models are picked from each runtime's common models (aliases first) or typed; registering an agent can record its runtime and model, and assignments now cover agents without a role, as a record of what they run on. As built: `Connector.describe()` and an optional `check()`; `GET /api/setup` and `POST /api/connectors/:id/check`; `worksWith` on agent registration and on `GET /api/runner`. Editing connections followed in work package 8.
8. ✅ **Set up and configured from the console** (2026-12-01, the open points of work package 7). The first admin is created in the console with a one-time setup code the server writes to a file ([ADR 0030](decisions/0030-first-admin-in-the-console.md)). Admins set each area's settings, the n8n action types, the pipeline, roles and the secrets files refer to on the Setup page; it goes over the environment and tenant files, is checked by assembling the tenant as the next start would, and applies on restart; secrets are encrypted under `TRIMTAB_SECRET_KEY` ([ADR 0031](decisions/0031-configuration-in-the-console.md), migration 024). Roles are registered as agents by Trimtab, so a fresh installation can assign and run them. Action types show their fields in words. `npm test` reads `DATABASE_URL_TEST` from `.env`. As built: `trimtab secret-key`; the CLI's checks still read the files. Not done: applying changes without a restart. The Codex and Gemini launchers were then run against the real programs; see the addendum to ADR 0028.
9. ✅ **One way to give runtimes their keys** (2026-12-01, from the maintainer's feedback that each runtime authenticated differently). [ADR 0032](decisions/0032-one-way-to-give-runtimes-their-keys.md): an API key per runtime on the Setup page, encrypted, shown as dots once set; a runtime is offered only if it can authenticate (key, the server account's login, or a cloud), and the Setup page says how each does. The key for secrets is created on first start if `TRIMTAB_SECRET_KEY` is not set.
10. ✅ **One process that restarts itself** (2026-12-01, from the maintainer's feedback that running Trimtab took several command lines). [ADR 0033](decisions/0033-one-process-that-restarts-itself.md): `npm start` and the service run a supervisor that starts the server again when an admin presses **Restart now** on the Setup page (audited, and reading `.env` again); the server migrates the database on start and warns in its log when the console build is older than its sources; Postgres from the compose file comes back after a reboot.
11. ✅ **Structured configuration, per-tenant live reload & console overhaul** (2026-12-01, full audit and UX/architecture refactoring). [ADR 0034](decisions/0034-structured-configuration-and-live-reload.md): splits installation settings from per-tenant configuration (`loadInstallationConfig`), adds typed `/api/config/*` endpoints with dry-run connection checks (SMTP, IMAP, GitHub, n8n) and per-tenant live reload (`reloadTenant`) without restarting the server, hardens multi-tenant isolation (`allowHostAuth`, strict git subprocess allowlist, default-tenant restart guard, `var:*` isolation), and fixes transactional policy re-evaluation + approval code invalidation on `amendAction` and `resolveIncident` state guards. Replaces the flat Setup page with a structured **Settings Hub** (`Overview`, `Integrations`, `AI Runtimes`, `Pipeline`, `Action Catalog`, `System`), modularizes the console CSS with light/dark/system theme switching and reusable Modal/Drawer/Toast primitives (zero browser-native dialogs), unifies Agents & Roles into a tabbed directory and detail page, adds guided policy YAML helpers, search/filters on Cases/Incidents/Audit with newest-first cursor pagination, and tabbed Case details.

Known limit: model cost of a pipeline's own agent runs (outside Trimtab's runner) is not counted against cost budgets yet; a pipeline can only report it in an action's reason.

## Phase 7 – Engineering cockpit (work without leaving Trimtab)

**Goal:** Turn Trimtab from a pure approval gate into a daily command center for developers and tech leads. Starting work, following agents live, reviewing real code diffs and CI results, steering an agent mid-course, and merging pull requests all happen inside Trimtab — without opening GitHub, an email client, or a terminal.

**Done when:** An approver opens a case directly in Trimtab (or from a synced GitHub issue), reviews and steers the planner's specification before code is written, follows the implementer's run live, inspects the full pull request diff, CI check statuses, and reviewer verdict right inside Trimtab's Decision Workspace, and approves the merge with a single keyboard shortcut — completing an entire real task without visiting GitHub once.

Work packages, in this order (each ends with green CI and updated docs):

1. ✅ **Direct case creation & GitHub Issues ingress.**
   - Console: `+ New case` modal/drawer on the **Cases** page (title, task description, target repository, optional starting role or pipeline trigger) so tasks no longer have to start with an inbound email.
   - GitHub Issues watcher (optional per repository, with label filter such as `trimtab`): synced issues open or attach to a case via `externalRef` and `url`, issue comments flow into the case conversation, and `issue.comment` / `issue.close` become built-in action types.
   - As built: `POST /api/cases` (and MCP `open_case`) accept an optional `description` stored in `messages` inside `insertCase`'s transaction and hashed into `case.opened` (`descriptionSha256`) without emitting an email `message.received` event; `+ New case` drawer on **Cases** lets approvers create a case, attach a task brief and optional external link, and optionally start an agent role immediately. `GithubApi` and `GithubConnector` add `issue.comment` and `issue.close` (with undo via comment deletion / issue reopen), `policies/default.yaml` rates both `T1` and grants them to pipeline roles, `IssueWatcher` syncs open issues (filtering out pull requests) and comments (`issue.comment` audit entry / `issue.commented` pipeline event) per tenant, and **Settings → Integrations → GitHub** exposes `TRIMTAB_GITHUB_ISSUES` and `TRIMTAB_GITHUB_ISSUE_LABELS` with live reload.
2. ✅ **In-console PR inspection: diffs, CI checks & review actions.**
   - Extend `GithubApi` and pull request routes to load changed files with unified diffs, commit history, and GitHub Check Runs / commit statuses (pass, fail, pending, with summaries and links).
   - Rich PR panel on the **Case** page and embedded inside `ActionCard` for `pr.merge`, `pr.open`, and `git.push`: file tree with `+/-` counts, syntax-highlighted unified diff viewer, live CI check badges, and the reviewer agent's verdict side by side.
   - Allow approvers to post PR review comments or request changes directly from Trimtab (audited and fed back into the case pipeline).
   - As built: `GithubApi` adds `listPullFiles`, `listPullCommits`, `listCheckRuns`, `getCombinedStatus`, and `createReview`; `PullRequestService.inspect` merges live files, unified patches, commits, check runs, and commit statuses into `GET /api/pull-requests/:id/inspect`, and `submitReview` (`POST /api/pull-requests/:id/review`) posts reviews to GitHub (falling back to a verdict comment when GitHub refuses single-token self-reviews with 422) and records them in the case + audit log under the approver's identity. `PullRequestInspector` renders file tabs, unified diffs with line numbers, CI check pills, commits, and an inline review form on **Case** and compactly inside `ActionCard` for `pr.merge` and `pr.comment`.
3. ✅ **Decision Workspace & keyboard-first Inbox.**
   - Upgrade **Inbox** into a fast triage workspace: desktop split-pane layout (queue list on the left, full decision package on the right), filters by tier/type/agent/case, and keyboard navigation (`j`/`k` move, `a` approve, `r` reject, `e` edit, `o` open case).
   - Enrich decision cards with case context (specification / acceptance criteria, diff + CI status for PRs, conversation context for mail) so a human can judge an action in under a minute without tab-switching.
   - As built: `InboxView` becomes a split-pane Decision Workspace with search, tier tabs (`T3 Critical`, `T2 Review`), agent filter, embedded `CaseContextPanel` (conversation/brief + prior case actions), and global keyboard triage (`j`/`k`, `a`, `r`, `e`, `o`) with visual `<kbd>` hints.
4. ✅ **Live agent run streaming & human steering.**
   - Stream active agent runs from `runner/agent-process.ts` to the console via Server-Sent Events (SSE): current tool call, files read/edited, partial output, and live token/cost counters — replacing black-box waiting while a run is active.
   - First-class **Steering** on a case: humans can post an instruction/note directly on the case to redirect the next agent run, and an explicit **Plan / Spec gate** (`plan.propose`) lets humans approve or adjust the implementation plan before the implementer starts coding.
   - As built: `runAgentProcess` streams live `stdout`/`stderr` chunks via `onOutput` into a bounded ring buffer on `AgentRunService` exposed at `GET /api/runs/:id/output` and `GET /api/runs/:id/stream` (SSE over tenant-scoped `fetch`); `AgentRuns` streams live output in the console while a run is active. `POST /api/cases/:id/notes` records human steering notes (`case.note` audit entry, `case.noted` pipeline event) with an optional immediate agent run trigger, surfaced via the **Steer agents / add note** form on **Case**. `plan.propose` is added as a `T2` built-in action type granted to `planner` with a structured summary/plan/acceptance-criteria renderer in `ActionCard`, and `agents/roles/planner.md` is updated to propose plans with `plan_propose`.
5. ✅ **Operational Cockpit overview.**
   - A command-center home view showing what needs attention right now: running agents with live status, queued decisions grouped by urgency, active incidents/paused scopes, today's spend vs. budget, and operational metrics (cycle time per case, first-pass approval rate, cost per merged PR).
   - As built: `readCockpitOverview` in `packages/db/src/cockpit-store.ts` powers `GET /api/cockpit`; `CockpitView` becomes the default home route (`#/`, with Inbox moved to `#/inbox`), showing KPI cards (waiting decisions & T3 blockers, active runs, 24h spend vs. daily budget, 30-day first-pass approval rate / cycle time / cost per merged PR), incident/paused-agent alerts, and two live operational columns for waiting decisions, active runs, recent cases, and recent runs.
6. ✅ **In-app Policy Editor & Solo/Team Governance Flow.**
   - Structured visual Policy Editor on the **Policy** page (agent capability matrix across all catalog + n8n action types, editable/reorderable rules table with shadowed-rule warnings, budgets/breakers/trust-ramp forms, bidirectional Raw YAML + live diff, and 1-click version rollback).
   - Solo-admin direct activation (`POST /api/policy/activate`, audited under `human:<admin>`) when only one active admin exists (or opted in for dev/setup), while preserving strict four-eyes `policy.change` (`T3`) in multi-admin teams.
   - Missing-capability health banners on both **Policy** and **Agents → Permissions & Access**.
   - As built: [ADR 0035](decisions/0035-in-app-policy-editor-and-solo-admin-activation.md) adds the browser-safe `@trimtab/policy/codec` (`parsePolicyDraft`, `serializePolicy`, `applyPolicyDraft`, `validatePolicyDraft` preserving comments and untouched YAML sections), `GET /api/policy/catalog` (connector + n8n action types, target fields, managed roles, `activeAdminCount`, `directActivationAllowed`), `POST /api/policy/validate`, `POST /api/policy/activate` (`PermissionError` when multiple active admins exist unless `TRIMTAB_POLICY_DIRECT_ACTIVATE=on`), and `POST /api/policy/versions/:seq/rollback`. The Console upgrades **Policy** (`PolicyEditor`, `AgentCapabilityEditor`, live diff confirmation modal, and version-history `Restore this version`) and **Agents → Permissions & Access** (missing-capability warnings + inline capability editor and deep links into the Policy Editor).
7. ✅ **Mandatory PR review gate, streamlined workflow & concise agent outputs.**
   - **Review-before-human gate:** Track automated review status per pull request against its current `headSha` (`pending_review` → `approved` / `changes_requested`). While the `reviewer` agent is queued or running (or has not yet reviewed the latest commit), show a clear waiting state on the PR and gate human PR-approval and `pr.merge` actions so a human cannot accidentally approve or merge before the automated review finishes; hold human PR notifications until the review is complete.
   - **Remove redundant workflow hops:** Replace free-text `"Approve"` comment parsing and the separate relay `release` LLM run for standard PR merges with a structured reviewer verdict (`approve` / `changes_requested`) that lets the pipeline deterministically queue `pr.merge` for human approval (or trigger `implementer` rework on `changes_requested`), reserving the `release` role for actual deployment steps (`deploy.*`).
   - **Deduplicate Case Overview & tighten output verbosity:**
     - Render each pull request only once on the Case **Overview** tab by unifying a queued `pr.merge` decision with its PR inspector instead of showing the full PR and reviewer comment twice (and a third summary inside `Agent's reason`).
     - Add explicit brevity and structure guidelines to role instructions (`agents/roles/*.md`) and runner prompts (`promptFor`): short structured verdicts, blockers first, at most a few concise bullets, 1–2 sentence `Agent's reason` fields, and no repeating action/PR content inside run summaries.
     - Collapse long run outputs and older/failed runs behind expandable previews on **Runs & Pipeline**, hide raw JSON undo notes in `ActionCard` behind readable formatting, display the PR description (`body`) in `PullRequestInspector`, and surface human approval/rejection steering comments directly in the Case **Overview** conversation.
   - As built: migration 025 adds `head_sha`, `review_status`, `reviewed_head_sha`, `reviewed_by`, `reviewed_at`, `review_summary` on `pull_requests`, `verdict`/`head_sha` on `pull_request_events`, and `propose_type`/`action_id` on `pipeline_triggers`. Built-in `pr.review` (`T1`, granted to `reviewer`) posts structured reviews and records verdicts directly against `headSha`; `git.push` and `PullRequestWatcher` sync `headSha` and reset `review_status` to `pending_review` (`pull_request.updated` / `pr.updated` event) whenever new commits arrive. `PullRequestService.reviewGateFor` and `ActionService.decide`/`propose` block human PR approval and `pr.merge` approval while automated review is pending or running and hold PR notifications until review passes. `packages/pipeline` adds deterministic `propose:` rules so `pipelines/customer-request.yaml` queues `pr.merge` directly on `pr.reviewed (approved)` without spawning a `release` LLM run, reserving `release` for deployments. All role instructions (`agents/roles/*.md`) and `promptFor` enforce concise outputs; Console unifies queued `pr.merge` cards with `PullRequestInspector`, displays PR descriptions and gate banners, formats undo suggestions cleanly, collapses long/older runs, and interleaves human decision comments into the Case conversation.
8. ✅ **Case traceability bar: first-class ClickUp & Git links.**
   - **Persistent Case Links & Artifacts bar:** Add a compact, always-visible link strip in the Case Header (across all tabs) for every external artifact belonging to the case: external ticket / ClickUp link (auto-linked from external ingress or actions carrying a ticket URL, and attachable/editable on console-opened cases), GitHub repository, branch (`tree` and `compare` links), pull request(s) with state badge, and pushed/merged/reverted commits.
   - **Automatic Git documentation:** Record every Git artifact produced during a case (branches, pushed commits, opened/merged PRs, review comment URLs, revert commits) as structured case references so nothing created in Git is ever hidden only in the **Timeline** or **Undoing** list.
   - **Clickable links everywhere:** Turn commit SHAs in `PullRequestInspector` (`Commits` list, using the fetched commit URL), PR review/comment entries, branch and repository labels in **Runs & Pipeline**, and action rows in **Actions & Undo** into direct links.
   - As built: migration 026 adds `case_artifacts` (`ticket`, `repo`, `branch`, `pull_request`, `commit`, `review`, `link`) with idempotent upserts; `ExecutionService` records repos, branches (`tree` + `compare` URLs), PR states, pushed/merged/reverted commits, review URLs, and external ticket/ClickUp links automatically on every executed action, and `listCaseArtifacts` merges stored rows with derived artifacts for historical cases. `GET /api/cases/:id/artifacts` (auditors) and `PATCH /api/cases/:id` (approvers, audited as `case.updated`) power `CaseTraceabilityBar` directly under the Case Header across all tabs, with inline ClickUp/ticket link editing and direct clickable links in `PullRequestInspector`, `AgentRuns`, and **Actions & Undo**.
9. **Dogfooding milestone (Trimtab builds Trimtab).**
   - Run 3–5 real small issues against Trimtab's own repository (or a staging branch) end to end exclusively through the cockpit, document every friction point where a human still had to leave Trimtab, and fix the top gaps.

## Phase 8 – Sandboxed verification & evidence-gated policies

**Goal:** Coding agents can safely run builds, linters, typechecks, and test suites inside isolated containers, and the policy engine can require verified evidence before allowing or auto-approving risky actions.

**Done when:** An implementer agent executes inside a network-isolated container sandbox, runs the repository's verification suite (`npm run check`), fixes a failing test on its own, attaches structured check results (and optional UI screenshots) to the case, and a policy rule enforces that `pr.merge` is held or denied unless checks passed and touched paths stay within allowed globs.

Work packages, in this order (each ends with green CI and updated docs):

1. ✅ **Containerized agent sandbox.**
   - Optional Docker-based isolation in the agent runner (configurable per role): mounts only the case's git worktree, blocks external network access except the Trimtab MCP gateway, strips host secrets, and enforces CPU/memory/timeout bounds.
   - Enables safe command execution (`npm test`, `npm run check`, builds) inside `implementer` and `reviewer` roles (closing open design decision #2 in [architecture.md](architecture.md)).
   - As built ([ADR 0036](decisions/0036-containerized-agent-sandbox.md)): `apps/server/src/runner/container-sandbox.ts` wraps Claude Code, Codex CLI, and Gemini CLI in ephemeral, non-privileged Docker containers (`--rm --init --cap-drop=ALL --security-opt=no-new-privileges:true --read-only --tmpfs /tmp`), mounting only the case worktree (`:rw` or `:ro` plus its worktree git metadata) with CPU/memory/PID limits, secret-free `-e NAME` forwarding, loopback-to-`host.docker.internal` MCP URL rewriting, and `docker rm -f` cleanup on abort/timeout. Configurable per role (`sandbox: container | host`, `sandboxImage`) or tenant (`TRIMTAB_SANDBOX_*`, with `TRIMTAB_SANDBOX_DOCKER` installation-only); migration 027 records `sandbox_mode` on `agent_runs` and in `agent.run_requested`; reference `docker/agent-sandbox.Dockerfile` added.
2. ✅ **Verification artifacts & visual preview evidence.**
   - Store structured verification artifacts per run/case (test pass/fail summaries, lint/typecheck output, diff stats, optional UI screenshots or preview URLs) and display them directly in the Decision Workspace and on `pr.merge` cards.
   - As built: migration 028 adds `verification_artifacts` (`checks`, `diff`, `preview`, `screenshot` with `status`, `head_sha`, `touched_paths`, structured `checks`, `diff_stats`, `preview_url`, and validated PNG/JPEG/WebP screenshots) audited as `verification.recorded` with a SHA-256 digest; `VerificationService`, `GET`/`POST /api/cases/:id/verifications`, and the run-scoped MCP tool `report_verification` let coding/review agents attach structured proof. Console renders `VerificationEvidence` directly inside `pr.merge` `ActionCard`s (Inbox Decision Workspace & Case Overview) and on Case Overview.
3. ✅ **Evidence- & path-aware policy rules.**
   - Extend `packages/policy` so rules can match on touched file paths (e.g. `docs/**` vs. `packages/db/migrations/**`) and require verification facts (e.g. `checksPassed: true`, `reviewerApproved: true`).
   - Enables progressive autonomy grounded in proof: low-risk verified changes can auto-merge while schema, auth, or policy changes stay `T3`.
   - As built: `packages/policy` adds `matchesPath` glob matching, `paths` (`any`, `only`, `none`) and `evidence` (`checksPassed`, `reviewerApproved`) rule conditions across `types.ts`, `parse-draft.ts`, `serialize.ts`, `evaluate.ts`, and `guard.ts` (all browser-safe in `@trimtab/policy/codec` and failing closed when evidence is absent). `ActionService.propose` resolves live verification facts (`VerificationService.latestFactsForCase`) and PR review state/files (`PullRequestService.reviewFactsFor`) before evaluation, recording the exact path/evidence rule label in the audit log; `PolicyView` displays path and evidence scopes in the Rules table.
4. ✅ **Shared project context packs.**
   - Versioned project guidelines (such as `AGENTS.md`, architecture conventions, coding rules) managed per tenant/repository and injected automatically into managed agent runs, with the context version recorded in the audit log.
   - As built: migration 029 adds immutable versioned `context_packs` (scoped tenant-wide or to one `owner/name` repository) and `context_versions` on `agent_runs`. `ContextPackService` and `GET`/`POST /api/context-packs` + `DELETE /api/context-packs/:name` audit `context_pack.published` / `context_pack.archived` with content SHA-256 digests. `AgentRunService` automatically captures active matching context pack versions when starting a run, records `contextVersions` in `agent.run_requested`, and injects those exact versions into the run prompt. Console adds **Settings → Context Packs** for admins and context version badges on run cards.

**Phase 8 done ✅ (2026-12-10).** All four work packages are implemented and verified with unit and Postgres integration tests: isolated Docker container sandboxes per role/tenant ([ADR 0036](decisions/0036-containerized-agent-sandbox.md)), structured verification & visual preview evidence (`report_verification` MCP tool + Decision Workspace UI), evidence- and path-aware policy rules (fail-closed glob & fact evaluation), and versioned shared project context packs injected automatically into managed agent runs.

## Phase 9 – Self-improving governance & team flow

**Goal:** Trimtab learns from human corrections over time, meets teams in their existing chat tools, and lowers the barrier to putting existing agent workflows under governance.

**Done when:** Repeated human edits or rejections on an agent's proposals surface a concrete, reviewable diff to improve that role's instructions; approvers can decide T2 actions from Slack or Teams; and a team can onboard an existing agent in Shadow Mode to see what a policy would have caught before enforcing it.

Work packages, in this order (each ends with green CI and updated docs):

1. ✅ **Role improvement proposals from human corrections.**
   - Analyze recurring patterns across `action.amended` and `action.rejected` entries per agent role and draft concrete proposed edits to `agents/roles/<id>.md` with linked examples as evidence. Applying a role update goes through human approval and is recorded in the audit log.
   - As built: `packages/core/src/role-improvements.ts` (`diffAmendedFields`, `extractCorrectionPatterns`, `draftRoleImprovement`), migration 030 (`role_improvement_proposals`), `packages/db/src/role-improvement-store.ts`, `RoleImprovementService`, and `GET`/`POST /api/agents/:id/improvements` + `POST /api/role-improvements/:id/approve|reject`. Recurring human amendments and rejections per action type draft a concrete `## Learned guidelines` update preserving YAML front matter and linking example cases/actions; admin approval validates the Markdown, applies `doc:role:<id>` via `SettingsService` (live-reloaded), and writes `role_improvement.proposed` / `role_improvement.approved` / `role_improvement.rejected` entries in the audit log. Console **Agent → Overview & Track Record** displays detected patterns, evidence links, line diffs, and approve/reject actions.
2. ✅ **Interactive chat approvals (Slack & Microsoft Teams).**
   - Deliver T2 approval cards (summary, diff/mail excerpt, Approve / Reject buttons) to Slack or Teams with verified user mapping (`channel: slack | teams`). T3 actions still link into the console for four-eyes review.
   - Migration 031 introduced contact-form IDs. [Migration 047](#approval-identity) retired those claims. The current [chat approval contract](reference.md#chat-ownership) requires a verified sender, current account authority and a signed callback. T3 stays in the console. The decision retains the channel and external identity for audit. Refusals are audited as `approval.chat_refused`.
3. ✅ **Shadow Mode & policy dry-run simulator.**
   - Observe-only mode per tenant or rule set that evaluates and logs what Trimtab *would* have queued, denied, or tripped without blocking live traffic, producing an onboarding impact report.
   - Replay simulator on the **Policy** page: test a draft YAML policy against the last *N* historical actions before proposing a `policy.change`.
   - As built: tenant-scoped `TRIMTAB_SHADOW_MODE` (`on`/`off`) and `TRIMTAB_SHADOW_MATCH` (optional action-type globs) run full policy and repeat-breaker evaluation while letting matching non-governance actions proceed (`policy.change`, `policy.change.undo`, and global `halt` kill switches remain strictly enforced), recording `shadowed: true` and `wouldHave` in `action.evaluated` audit entries. `packages/db/src/shadow-store.ts` powers `GET /api/policy/shadow-report` (auditor impact summary + breakdown + recent entries) and `POST /api/policy/simulate` (admin read-only replay of up to 500 historical actions against a draft YAML policy). Console **Policy** displays a Shadow Mode banner & impact breakdown and embeds the dry-run replay simulator directly inside `PolicyEditor`.
4. ✅ **Deterministic payload guardrails (secret & PII scanning).**
   - Built-in deterministic scanners in the Action Gateway to detect leaked secrets (API keys, private keys, tokens) and configurable PII patterns in outbound actions (`mail.send`, `pr.open`, `pr.comment`, webhooks), denying or escalating them to `T3` before anything leaves the system.
   - As built: `packages/core/src/guardrails.ts` provides browser-safe deterministic secret detectors (AWS, GitHub, OpenAI, Anthropic, Google, Slack, Trimtab tokens, JWTs, PEM private keys, Bearer headers) and checksum-validated PII detectors (Luhn credit cards, ISO 13616 IBANs, US SSNs, plus tenant-configurable custom regexes) with `redactSecretsInPayload` so raw leaked secrets never enter Postgres or `audit_entries`. `packages/policy` adds an optional `guardrails:` YAML block (`secrets: deny|escalate|off`, `pii: deny|escalate|off`, `match`, `customPatterns`, defaulting to `secrets: deny`, `pii: escalate` across built-in outbound actions and all n8n webhooks). `ActionService` enforces guardrails on both `propose` and `amend` (immune to Shadow Mode) and records redacted `guardrailFindings` (`limitedBy: 'guardrail'`) in `action.evaluated`; Console **Policy** displays the active guardrail settings.

**Phase 9 done ✅ (2026-12-10).** All four work packages are implemented and verified with unit and Postgres integration tests: role improvement proposals from recurring human corrections (migration 030), interactive Slack & Microsoft Teams T2 approvals with verified user mapping and HMAC verification (migration 031), observe-only Shadow Mode with onboarding impact reports & read-only historical policy replay simulation, and deterministic secret & PII payload guardrails with automatic redaction on denied proposals.

## Phase 10 – Spec-driven planning & pre-code review

**Goal:** Catch specification gaps, ghost file paths, and project guideline violations *before* coding agents spend tokens — using Trimtab's native action gateway, path-aware policies, and review gates instead of external markdown-only CLI workflows.

Work packages:

1. ✅ **Structured implementation plans & automated plan-review gate** (2026-12-11, [ADR 0037](decisions/0037-structured-plans-and-plan-review.md)).
   - Backward-compatible structured fields on `plan.propose` (`tasks`, `plannedPaths`, `assumptions`, `outOfScope`, `guidelineChecks`) with normalized `plannedPaths` fed into path-aware policy evaluation on both `propose` and `amend` (shipped `policies/default.yaml` escalates plans touching `**/migrations/**`, `**/auth/**`, or `**/auth.*` to `T3`).
   - Built-in `plan.review` (`T1`, granted to `reviewer`), `action.queued` and `plan.reviewed` pipeline events, and an automated plan-review gate (`review-proposed-plan` in `pipelines/customer-request.yaml`) that holds human notifications and approval until `reviewer` finishes, then surfaces verdicts and findings directly in the plan card (`GET /api/actions/:id/review-gate`).
   - Updated `planner`, `implementer`, and `reviewer` role instructions, formatted MCP `case_actions` output, rich plan cards in `ActionCard`, and a structured `plan.propose` editor in `AmendForm`.
