# Console usability checks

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

**Participant check pending.** Ask an operator to identify the active agent, stage and last confirmation within ten seconds at each width without opening history. Record whether they can distinguish the approval wait from lost contact and explain which work a restart can stop.

## Workflow setup and recovery · 2026-12-13

Chrome covered the connection form and in-place approval upgrade at 390 and 1280 pixels in light and dark themes. Keyboard checks opened setup, selected the amount and revision, saved a connection, recovered focus, downloaded the delivery check and opened the n8n drawer. The guided action preset appeared once. The sample's excluded value was absent from the request. Invalid input, pending work, an unreachable executor and access loss had distinct outcomes. A stale reconciliation sequence could not submit an old confirmation.

The extracted Windows package served an administrator and auditor in separate browser contexts. Both saw the same synthetic case. Only the administrator saw restart and delete controls. Stopping the process interrupted both sessions. Both refreshed after restart. A report sent after closing both pages remained visible after sign-in. The separate activity rehearsal updated eight open views in 4,842 ms.

The tests used synthetic data on one machine. Independent workstation setup, certificate trust from the n8n host, operator timing and unassisted identification of the approval boundary remain open. Use the [handover exercise](shared-setup.md#handover-check).

[Desktop light](images/workflows-light.png) · [Desktop dark](images/workflows-dark.png) · [Phone light](images/workflows-phone-light.png) · [Phone dark](images/workflows-phone-dark.png)
