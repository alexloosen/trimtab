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
