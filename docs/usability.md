# Console usability checks

## Discovering existing steps · 2026-12-15

Open [Existing n8n steps](images/workflow-discovery-light.png) under Settings → Workflows. Use **Discover workflows** to inspect the available parents. Select a step to reveal its mapping options. A saved draft opens with the keyboard focus on its heading. Existing connections keep their instructions collapsed and show the setup state beside coverage. The [phone view](images/workflow-discovery-phone-dark.png) stacks the fields.

The [browser exercise](../apps/console/test/policy.browser.ts) covers failed and empty scans, saving a draft, both downloads, a blocked activation before the test, a changed parent, disconnection and keyboard focus at 390 and 1280 pixels in light and dark themes. In the [integrated exercise](../apps/console/test/activity.integration.ts), Chrome connected to a disposable server, selected a trigger and waited for the assigned reporter's check. Activation opened no case. The first observation produced a case link. The local n8n fixture received only GET requests.

For the human walkthrough, ask an operator to locate the reporting worker, explain why a successful test leaves coverage unverified and identify the original write to disable before a cutover. Use a disposable workflow. The automated exercises do not certify a production workflow.

## Connecting a worker · 2026-12-15

Open [Settings → Workflows → Connect a worker](images/connect-worker-light.png). Select an active agent or register a new one. Check the tenant and agent shown in the suggested credential name. After saving the token, dismiss it and switch between n8n and Direct worker. The [phone view](images/connect-worker-phone-dark.png) keeps the optional write path collapsed.

The [browser tests](../apps/console/test/policy.browser.ts) exercised registration at 390 and 1280 pixels in light and dark themes. They verified all five files were inactive, contained no credentials and bound HTTP requests to the expected worker. The [browser integration](../apps/console/test/activity.integration.ts) registered an agent on a disposable server, checked the wrong identity and the correct one, then reloaded the page. The token stayed out of the audit and the reloaded page. The credential check opened no case.

For a human walkthrough, ask an operator to identify the credential and execution that a second workflow should use on the same ticket. Ask which response permits the worker to start, what to do if the response goes missing, and how to establish that a specific write was actually governed. Keep the parent inactive during setup.

## Intervening on a ticket · 2026-12-15

From [Home](images/ticket-attention-dark.png), distinguish an implementer working alongside a reviewer from two active implementers. Open the next decision with the keyboard. In [Current activity](images/worker-controls-light.png), expand **Workflow roles** and **What happens on the next poll?**. Find the source rule and last label check, the reporting channel, the execution link and the executor responsible for a proposed write.

The [browser tests](../apps/console/test/policy.browser.ts) use light and dark themes at 390 and 1920 pixels. They cover direct decision focus, a failed check, partial cost, a changed lock during review, the scope of a stop and the absence of operator buttons for auditors. The [integration test](../apps/console/test/activity.integration.ts) submitted a [stop request](images/worker-stop-phone-dark.png) in a phone-width session. It followed the queued action, approval, reporter acknowledgement and final cancellation, then found the operator's reason and approval through **My decisions**. The test server runs one executor step explicitly. Separate approver and auditor sessions checked the scope of a hold.

On a synthetic ticket, the participating implementation bridge consumed an authorized stop before proposing publication. A second rehearsal exercised two schedulers and a held ticket. The versioned source test replaced its lock between acknowledgement and a conditional DELETE. The source refused the stale operation and accepted a fresh request exactly once. Twelve concurrent retries of one observation produced one audit entry. When a receipt for version 4 arrived after a poll for version 5, the case showed which version was released and kept the replacement available for separate review.

These checks used disposable data. Record a human operator's times, mistakes and questions on the actual installation separately.

[Home in light mode](images/ticket-attention-light.png) · [Case in dark mode](images/worker-controls-dark.png) · [Phone in light mode](images/worker-stop-phone-light.png)

## Comparing run origins · 2026-12-15

The [Chrome tests](../apps/console/test/policy.browser.ts) use two implementers on one case. At 1920 pixels Home shows the scheduled worker and the person-started Trimtab run side by side. At 390 pixels the cards stack. In both themes the operator can expand each origin for its own runtime, model and control limits. A manual start never inherits the polling interval. A reporting connection identifies its name and leaves the trigger unknown.

The [live browser exercise](../apps/console/test/activity.integration.ts) pairs a wide approver session with a phone-width auditor on Home. Pausing new starts leaves the scheduled attempt running on the auditor's screen. After the worker reports failure, the next poll is blocked. On resume, one manual start replaces the earlier origin and the competing poll receives no grant. The test verifies the audit chain.

Both browsers used one machine and a disposable database. For the maintainer check, ask a second person to identify the two starts from Home, find the source execution, name who can act next and explain what a hold leaves running. Record time, wrong turns and assistance. Human acceptance is pending.

## Returning to a case · 2026-12-14

The [browser tests](../apps/console/test/policy.browser.ts) check order and keyboard filtering in light and dark mode at 390 and 1920 pixels. Find a decision without a comment, the previous vote, a cancellation, an edit and a steering note. Open **My decisions** and check that another person's vote stays out of that view. In a separate case with no worker reports, a direct agent proposal precedes the approval and n8n execution. The trigger remains unknown.

Check a changed PR at 390 and 1280 pixels. The review form offers one outcome and a single submission. A comment-only fallback, a disconnected review and a separate merge authorization each have their own explanation. The hold dialog returns focus on Escape and refuses a stale confirmation. The [live browser tests](../apps/console/test/activity.integration.ts) use a disposable Postgres database.

For the participant check, let someone return to a case they worked on earlier. Ask who started the work, which decision they made and what the next poll can start. Record time, hesitation and any incorrect interpretation. Human validation remains open. See [the decision](images/case-decision-light.png) and [the scope of a hold](images/case-hold-dark.png).

## Approval identity and staging · 2026-12-14

The [Chrome tests](../apps/console/test/policy.browser.ts) use synthetic responses at 390 and 1280 pixels in light and dark mode. **Account → Chat approvals** showed the private command, required a signed reply before offering confirmation and displayed the verified sender before removal. Email edits sent only email preferences.

Gateway sessions hid local password and email approval controls. **Users → Contact** identified a previously linked Teams account. The disable dialog explained revocation and an administrator could remove the link separately without granting a new one.

On a recovered case, **Release progress** showed the healthy restored digest, linked incident and unchanged merge. Keyboard expansion revealed the approving person, action and health check. The full digest fit both widths. These checks cover browser behavior. The [Docker rehearsal](roadmap.md#staging-recovery) measures the provider result separately.

## Isolated jobs · 2026-12-14

The [browser checks](../apps/console/test/policy.browser.ts) open **Settings → AI Runtimes** in light and dark mode at 390 and 1280 pixels. The isolated fixture identifies the proxy, keeps the notice about data shared with the provider visible, removes API key entry and fits the viewport. No settings request is sent. A separate reconnect check holds a workflow response open while access changes and verifies that the console checks again after it completes.

At the same widths and themes, a case with two open PRs requires a selection in **Inspect runs**. Choosing #42 submits the repository, PR number and full commit shown in abbreviated form. A changed-head refusal remains visible without overflow.

## Provider outcomes · 2026-12-14

[Chrome tests](../apps/console/test/policy.browser.ts) opened **Cases → Actions & Undo** with an unconfirmed action at 390 and 1280 pixels in light and dark mode. The attempt ID remained visible without page overflow. The button required both a choice and an evidence note. Each submission sent one request with the displayed attempt ID, then showed the recorded outcome without a second decision control. The phone fixture recorded an observed effect and the desktop fixture recorded absence.

An approver could inspect the attempt without a write control. A missing guided receipt led to **Runs & Pipeline → Reconcile a stopped workflow** at both widths in each theme. These checks used synthetic responses. Participant validation remains pending.

## Baseline · 2026-12-12

The paths below describe the original interface on main before 11.1. Use synthetic data only. Browser checks measure mechanics. No participant has completed a study. For each attempt record the fixture, role, completion, elapsed seconds, wrong turns and the participant's explanation in the private study record. Repeat with the same fixtures after the relevant change.

| Task and fixture | Original path | Human baseline / repeat |
| --- | --- | --- |
| Implementer pushing agent/export vs main, default policy with 100 rules | Policy → scroll past tiers and rules → Capabilities → compare target with Rules and Budgets manually | Pending / pending |
| Require review of Clarifier mail, mail.send currently allowed for both Clarifier and Intake | Policy → Edit policy → Rules & Tiers → insert agent exception before mail.send → diff | Pending / pending |
| Export plan waiting for review | Cockpit → Cases → Export → timeline and pending actions | Pending / pending |
| Export PR with a failed test | Case → pull request → verification evidence → review | Pending / pending |
| Test repository with no credentials | Settings → Integrations → Action Catalog → Outbox | Pending / pending |
| Repeated proposal incident | Top bar → Pause pipeline or Halt everything → Incidents → affected case | Pending / pending |

Use the [study criteria](development-plan.md#how-to-judge-the-redesign). Wrong targets and misunderstood approvals block rollout. Do not exercise live controls during the study.

## Repeatable mechanics

Run `npm run test:browser` after installing the workspace dependencies. Chrome runs headlessly with all API requests intercepted. Set `CHROME_PATH` to select an installed Chromium executable. Run `npm run screenshots` to rebuild the console and refresh the full README tour in both themes. The [capture script](../apps/console/test/screenshots.ts) uses [fixed synthetic responses](../apps/console/test/tour-data.ts), blocks external requests and needs no database or sign-in.

On 2026-12-12 the initial console rendered 118 table rows at 1280 and 390 CSS pixels in both color schemes with the 100-rule fixture. The new overview rendered zero. Browser assertions cover the branch comparison, a scoped mail change, budget and scan editing, keyboard navigation, cancellation and stale drafts. Participant completion, time, wrong turns and explanation remain unmeasured.

## Coverage on 2026-12-12

The browser suite uses keyboard input in light and dark Chrome at 390 and 1280 CSS pixels. It covers task routing, draft conflicts, permission errors, Home and case navigation, stable queue selection, recovery previews, PR scope and review fallback, practice and project setup, bulk role changes, integration disclosures, pipeline preview, containment, audit verification, release status and sign-in errors. Role-specific fixtures include administrator, approver and auditor access. These checks do not measure participant understanding. The tests use intercepted API responses. Real database and connector behavior is checked separately by the server suite.

Still required are the timed participant sessions, a full journey across real test integrations and a screen-by-screen review of accessibility, focus return, stale-data handling and error states. The 20 screenshot pairs cover Home, Inbox, Cases, release evidence, policy checks and replay, agents, setup, pipeline preview, incident recovery and audit verification.

## External activity · 2026-12-13

The attempt history tests use two attempts on one case. At 390 and 1280 pixels in light and dark Chrome, Enter opens the publication reason. The check, PR and implementation plan appear only on the attempt that created them. Separate fixtures verify the execution link, a measured zero cost and the label **Cost unknown**.

The [synthetic ticket](../apps/console/test/tour-data.ts) starts with an interrupted managed planner. The original Chrome regression timed out after ten seconds waiting for the implementer. The new browser tests keep the case open, change the response, check the last confirmation, reload and use Enter on **Inspect runs** to find the planner. They run at 390 and 1280 CSS pixels in light and dark mode. Other fixtures cover a workflow with no reported agent, loading, read errors, permission loss, recovery, waiting, a failed run and a later skipped poll. Refresh the [light](images/external-activity-light.png) and [dark](images/external-activity-dark.png) images with `npm run screenshots -- external-activity`.

A separate local check served the built console from the test server against disposable Postgres. Two signed-in auditor views at 390 and 1280 pixels showed the implementer 2,911 ms after sending a synthetic start over HTTP. Reload preserved the snapshot. Resending it had no effect and the next two reports showed waiting and success. This measures one local update. Participant identification of the agent, stage and last confirmation within ten seconds remains unmeasured.

## Shared case activity · 2026-12-13

Run `npm run test:activity` with Chrome and the local test database available. The [integration test](../apps/console/test/activity.integration.ts) builds the console and uses the server test harness, which resets the disposable `_test` database. Run it separately from `npm test` and `npm run check`.

Eight signed-in auditor views opened Home, Cases, Agents and the case at 390 pixels in dark mode and 1280 pixels in light mode. An interrupted planner was already recorded. From the first synthetic HTTP report, all eight views showed the implementer editing, the reviewer waiting for approval, the confirmation time and one pending decision in 4,808 ms. Two repeats took 4,803 ms and 4,831 ms. No second managed job started and the audit chain verified.

The [browser suite](../apps/console/test/policy.browser.ts) exercises both themes at both widths. It checks source links, ownership, elapsed time, a long approval wait, recent outcomes and read-only access. All four views preserve a confirmed merge after a skip and show a subsequent deployment failure. Other fixtures cover loading, empty and stale results, loss and restoration of permission, the contact warning, keyboard access to pause and stop controls and duplicate-work warnings. The incident form preserves the case link, returns focus on Escape and surfaces submission errors. Fixture requests stayed local.

See the [desktop](images/live-cases-light.png) and [phone](images/activity-phone-dark.png) layouts. Refresh these and the related guide images with `npm run screenshots -- cockpit live-cases activity-phone case-overview external-activity delivery agent-assignments`.

**[After the roadmap](roadmap.md#after-the-roadmap).** During the maintainer's separate-machine test, time how long it takes to identify the active agent, stage and last confirmation at each width without opening history. The target is ten seconds. Record whether the approval wait is distinguishable from lost contact and which work a restart can stop.

## Workflow setup and recovery · 2026-12-13

Chrome covered the connection form and in-place approval upgrade at 390 and 1280 pixels in light and dark themes. Keyboard checks opened setup, selected the amount and revision, saved a connection, recovered focus, downloaded the delivery check and opened the n8n drawer. The guided action preset appeared once. The sample's excluded value was absent from the request. Invalid input, pending work, an unreachable executor and access loss had distinct outcomes. A stale reconciliation sequence could not submit an old confirmation.

The extracted Windows package served an administrator and auditor in separate browser contexts. Both saw the same synthetic case. Only the administrator saw restart and delete controls. Stopping the process interrupted both sessions. Both refreshed after restart. A report sent after closing both pages remained visible after sign-in. The separate activity rehearsal updated eight open views in 4,842 ms.

The tests used synthetic data on one machine. Phase 17 is complete. The [handover exercise](shared-setup.md#handover-check) preserves workstation setup, certificate trust from the n8n host, operator timing and identification of the approval boundary for the [maintainer's later test](roadmap.md#after-the-roadmap).

## Connecting a second PC · 2026-12-14

The first setup attempt on another machine stopped at Docker startup just after a DNS prompt. The launcher had already accepted the hostname. The user had no clear way to join the existing server or identify the missing engine.

The [Windows guide](shared-setup.md#connect-a-windows-desktop) now starts with the existing-server path. Settings shows the shared HTTPS address when available and pairing steps for a local session. The Chrome checks exercised both the read-only view and the configured address, including narrow and wide layouts in light and dark mode.

The maintainer confirmed successful pairing and sign-in with an existing account on a separate desktop. Comparing the same case across roles and reconnecting after a server restart remain part of the round trip.

[Desktop light](images/workflows-light.png) · [Desktop dark](images/workflows-dark.png) · [Phone light](images/workflows-phone-light.png) · [Phone dark](images/workflows-phone-dark.png)

## Project access · 2026-12-14

[Four Chrome checks](../apps/console/test/policy.browser.ts) used a synthetic approver with read-only access to a second project. At 390 and 1280 pixels in light and dark themes, only the actionable request appeared in Inbox. The first vote removed it. The case showed the vote and **Waiting for another approver**. The first reviewer could not vote again by button or keyboard.

The [decision readiness example](reference.md#decision-readiness) shows a running review, a change request and a ready decision on one screen. A [signed-in Chrome test](../apps/console/test/activity.integration.ts) checked the transition on disposable Postgres. It opened Inbox during review, recorded an automated verdict, ended the reviewer run and requested a change through the console. It checked the empty inbox, the case label, the recorded rejection and the audit chain. The test did not contact GitHub.

The case page offered only the assigned agent, and the new-case picker offered only the writable repository. Reports and Settings stayed out of navigation. The form fit each viewport without horizontal scrolling.

These checks use fixture responses. [API and MCP tests](../apps/server/test/project-access.test.ts) exercise enforcement against Postgres. No participant session took place.

## Integration previews · 2026-12-14

[Chrome checks](../apps/console/test/policy.browser.ts) opened the mail, GitHub and n8n drawers in both themes at 390 and 1280 pixels. Editing the server updated the preview locally. A URL containing a password, private path and token showed only its origin. The preview listed n8n schema fields, hid stale field names after an advanced YAML edit and explained provider access before enabling a runtime. The previews fit both viewports. No configuration change or connection test was submitted.

In the same four layouts the case timeline showed a prior event with an embedded result and new events referencing a result or error by hash. These are automated fixture checks. No participant session took place.
