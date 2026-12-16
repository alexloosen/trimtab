# Trimtab

**Review what AI agents want to do before they act.**

Trimtab sits between your agents and systems such as GitHub, email and ticket boards. An agent proposes a structured action. A versioned YAML policy decides whether to allow it, ask a person or block it. Trimtab records the proposal, decision and outcome in a tamper-evident audit log.

[Try it locally](#try-it) · [Console tour](#a-tour) · [Connect n8n](#connect-an-n8n-workflow) · [Configure a project](#make-it-yours) · [API and CLI](docs/reference.md) · [Roadmap](docs/roadmap.md)

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/external-activity-phone-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/external-activity-phone-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/external-activity-dark.png">
  <img alt="Case TT-43 shows an implementer editing, a reviewer waiting for approval, and one pending decision." src="docs/images/external-activity-light.png">
</picture>

*One ticket, two workers. The implementer last checked in 12 seconds ago. The reviewer is waiting for a decision on an email about workouts that cross midnight.*

## Try it

**Already running Trimtab?** Keep one server and one case history. On a second PC, use the company HTTPS link or [pair a Windows desktop on the same LAN](docs/shared-setup.md#connect-a-windows-desktop). Only the [server owner](docs/shared-setup.md#server-owner) runs **Trimtab.cmd** and Docker. Colleagues sign in from a browser and n8n can keep reporting after everyone closes the console.

For a local demo, use Node.js 24 or later and Docker with Compose. Start in a fresh checkout with the default local database and no live integrations. The seed command writes three sample cases to the configured database.

```powershell
npm ci
npm run services:up
npm run db:migrate
npm run demo:seed
npm run dev
```

Open [the console](http://127.0.0.1:5173) and create the first administrator using the setup code in `data/setup-code.txt`. The development server proxies API requests to port 4100. On Windows, use `npm.cmd` if PowerShell blocks `npm`.

1. In **Settings → Overview**, choose **Practice without credentials**. Approve or reject a sample email. This exercise stays in the browser and creates no audit entry.
2. Open **Inbox** and select a seeded email. Check the recipient, policy reason and execution mode. With the default simulated connector, approve the message and find it in **Outbox**.
3. Open its case. Choose **My decisions** in **Work history** to find your decision. In **Audit Timeline**, expand the evaluation to see the policy version and compare it with the execution entry.

<details>
<summary>Compare a practice decision with a simulated action in Outbox</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-hub-dark.png">
  <img alt="Settings Overview after a practice approval, with the project setup option and integration status." src="docs/images/settings-hub-light.png">
</picture>

The **Outbox** records simulated actions that went through the normal approval and execution workflow. In this example, mail and ticket comments are simulated. Closing tickets requires a real connection, so that work waits.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/outbox-dark.png">
  <img alt="Outbox with a simulated ticket comment and email, plus a warning that ticket closure is held." src="docs/images/outbox-light.png">
</picture>

</details>

## Why Trimtab

- **One case per request.** Follow an [external workflow](docs/pipeline.md#report-external-activity) from the first report through retries and review. See who is working, who is waiting and when they last checked in.
- **One place to make decisions.** Managed roles and external MCP or REST clients propose the same action types. Keep credentials for external effects with the connectors. A person reviews the exact revision and target that would run.
- **Rules you can inspect.** Check an agent's grant, the first matching rule, evidence requirements and limits. Configure rate and spend budgets, automatic pauses, payload scanning and earned trust. A language model does not decide which rule applies.
- **Recovery you can inspect before acting.** Pause an agent, pause the pipeline or halt execution. Preview which steps can be restored, which need a compensating action and which require manual work. Every proposed undo goes through policy.

```mermaid
flowchart LR
    agent[Agent] -->|Propose| policy{Policy and safeguards}
    policy -->|Allow| worker[Executor]
    policy -->|Queue| person[Human review]
    person -->|Approve revision| worker
    person -->|Amend| policy
    policy -->|Deny| stop[Stopped]
    person -->|Reject| stop
    worker -->|Real| connector[Connector]
    worker -->|Simulated| outbox[Outbox]
    policy -.-> audit[(Audit log)]
    person -.-> audit
    worker -.-> audit
```

## A tour

The screenshots show the built console in light and dark mode. The fictional fitness project and invoice workflow show examples beyond the three seed cases. All data comes from [local fixtures](apps/console/test/tour-data.ts).

### Find the next decision

**Home** shows open runs, blockers, pending decisions and recent outcomes. The date filter has two active workers. The mobile date picker needs an operator to resume its pipeline. Three proposals are ready in **Inbox**.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/cockpit-dark.png">
  <img alt="Home shows two concurrent workers, a paused case, four decisions and a recent triage result." src="docs/images/cockpit-light.png">
</picture>

**Inbox** shows decisions ready for you. Follow automated reviews and revision requests in **Cases**. Use `J` and `K` to navigate, `O` to open the case, and `A`, `R` or `E` to approve, reject or edit when available. A refresh keeps the selected action and revision. If another reviewer changes the proposal, reopen the current revision before deciding.

**Project access** is optional. The deployment owner can set `TRIMTAB_PROJECT_ACCESS` to limit people and agents to specific repositories and require two people to approve selected operations. Your first vote clears the item from your inbox. The case records your vote and shows **Waiting for another approver**. See the [access matrix and two-project example](docs/pilot-runbook.md#authority).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/inbox-dark.png">
  <img alt="Decision Inbox with two customer emails and a policy change ready for review." src="docs/images/inbox-light.png">
</picture>

*The clarifier wants to email a customer. A reviewer has already edited the question. Revision 2 shows the proposed message, who changed it and how it would run. This example goes to the simulated Outbox.*

<details>
<summary>Follow a case from the ticket to the decision and audit entry</summary>

**Cases** puts running work first. Look above the title for a blue **Open** circle or green **Closed** check and the current steps. A moving pencil means editing or planning, a magnifier means triage or review, and two checks mean verification. **Motion** pauses animation on this browser. The labels stay visible. Search by status, agent, stage, reference or title.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/case-status-phone-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/case-status-phone-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-status-dark.png">
  <img alt="Cases shows a running edit, a closed request with a confirmed ClickUp status and a waiting reviewer." src="docs/images/case-status-light.png">
</picture>

**Cases** also separates active automated reviews, requested revisions and ready decisions so waiting merges stay out of your inbox until their commit is ready.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/decision-states-phone-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/decision-states-phone-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/decision-states-dark.png">
  <img alt="Cases separates a running automated review, a pull request awaiting revision and one ready decision with a direct link." src="docs/images/decision-states-light.png">
</picture>

If a requested feature already exists, [configure verified closure](docs/reference.md#answered-feature-requests) to send instructions and close the ticket under policy. The case closes after Trimtab confirms the ticket's closed status. For an older answer, use **Review earlier reply** on the case. **Work history** puts stages, decisions and resolutions in time order. **My decisions** includes your votes, edits and steering notes.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/activity-phone-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/activity-phone-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/live-cases-dark.png">
  <img alt="Cases shows both workers on the date filter, their confirmation times and the remaining decision." src="docs/images/live-cases-light.png">
</picture>

Home, Cases, the case header and Agents show the [same activity](docs/reference.md#case-activity). **Inspect runs** shows earlier attempts and their evidence. **Contact lost** means the outcome is unknown. Follow the source execution link and [check what happened](docs/reference.md#workflow-recovery) before starting more work.

Scheduled workflows can [claim a step before calling a worker](docs/pipeline.md#claim-a-step-before-starting-work). A later poll skips an implementation whose linked PR has merged, even if the ticket still looks open. A deliberate reopen starts a new revision on the same case and goes through policy again.

Use [**Pause new starts**](docs/images/case-hold-light.png) for a step that has already claimed work. Give a reason and find the case again under **Cases → Paused**. The hold survives later polls and leaves the ticket unchanged. Existing workers, authorized actions and other steps can continue. **Resume new starts** allows the next eligible request. It never replays an earlier grant.

Open [**Cases → Needs attention**](docs/reference.md#ticket-attention) to find overlapping work, lost contact, failed checks and decisions across your projects. On the case, [**Workflow roles**](docs/images/worker-controls-light.png) separates the scheduler, worker, reporting connection, pipeline rule and executor. A participating worker can accept a [**Request stop**](docs/reference.md#worker-commands) for its current attempt. Check for worker confirmation. If the worker has no stop channel, inspect its execution at the source.

If a client sends only a proposal, the case can show who proposed it and when. A successful n8n action means n8n carried out that action. The agent's start time and trigger remain unknown. Open [**My decisions**](docs/images/case-decision-light.png) to inspect your part of the history.

For the CSV export, the pull request is open and a new commit needs review.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-overview-dark.png">
  <img alt="Case TT-41 shows code review, release progress, the linked pull request and a merge waiting for review." src="docs/images/case-overview-light.png">
</picture>

**Actions & Undo** groups steering notes, link editing and recovery with the decision maker and status of each action. Restart and delete have a separate disclosure for administrators. The ticket comment in this example was simulated.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-actions-dark.png">
  <img alt="Action history with a queued merge, executed branch push, draft pull request and simulated ticket comment." src="docs/images/case-actions-light.png">
</picture>

**Audit Timeline** shows the latest events first. Entry 348 explains why the merge went to the queue. Open the event to see the recorded fields.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-timeline-dark.png">
  <img alt="Expanded policy evaluation for the queued merge with its tier, reason, revision, policy version and hash." src="docs/images/case-timeline-light.png">
</picture>

</details>

### Connect workers to a shared ticket

Open **Settings → Workflows → Connect a worker** to register an external agent or select an existing one. The [worker guide](docs/workers.md) covers the credential check, reusable n8n sub-workflows and direct REST and MCP clients. Use one external reference across workers and keep the parent execution on each report. A proposal key lets a worker recover the same action after a lost response.

Already running n8n? [Discover existing steps](docs/workers.md#discover-existing-steps) with a dedicated workflow read key. Choose where to observe, gate a start or replace one direct write with a policy action. A test and administrator activation are required for each mapping. Discovery is optional and never edits n8n.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/connect-worker-phone-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/connect-worker-phone-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/connect-worker-dark.png">
  <img alt="The worker guide shows the selected reporting identity, credential check and n8n helper downloads." src="docs/images/connect-worker-light.png">
</picture>

### Connect an n8n workflow

In **Settings → Workflows**, [connect a reporting agent](docs/shared-setup.md#workflow-owner) and choose a field that identifies the work across executions. In **Observe** mode, two runs for invoice `INV-42` share a case. The workflow retains control of each step.

<details>
<summary>Preview the invoice fields and approval threshold</summary>

Use a synthetic sample to preview what Trimtab will store. This invoice totals 125, above the approval threshold of 100. The sample stays in the browser.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/workflows-phone-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/workflows-phone-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workflows-dark.png">
  <img alt="The invoice preview shows reference INV-42, region West, revision 1 and a total of 125 that requires approval." src="docs/images/workflows-light.png">
</picture>

</details>

To [add approval to one step](docs/shared-setup.md#add-a-governed-test-step), check delivery, publish the test executor in n8n and verify the return path. Here, only **Post invoice** can be blocked. The included executor writes to a test ledger. Replaying a revision creates no second approval or write.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/workflow-status-dark.png">
  <img alt="Invoice intake has approval enabled. The last report arrived two minutes ago, two actions are pending and Disconnect is disabled." src="docs/images/workflow-status-light.png">
</picture>

*The connection has received four of the five report types. No failure report has arrived yet. Finish the two pending actions and reconcile open runs before disconnecting.*

### Check a permission and review a change

In **Policy → Check a permission**, try `implementer`, `git.push` and a branch such as `agent/csv-export`. Compare the answer with `main`. The check explains the grant, decisive rule, execution mode and limits without proposing an action. It flags checks that still need the real payload.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/permission-check-dark.png">
  <img alt="Read-only permission check for a push to agent/csv-export with the matching rule, a missing payload check and current hourly usage." src="docs/images/permission-check-light.png">
</picture>

Choose **Change a policy** to edit one grant, approval rule, limit or safeguard. In this example, reducing the hourly push limit from 30 to 20 would require approval for one more historical action. The replay compares 31 proposals and excludes one with missing usage data. Expand an example to see both reasons.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policy-editor-dark.png">
  <img alt="Read-only replay showing one newly queued push, one excluded example and a reason for proposing the lower rate limit." src="docs/images/policy-editor-light.png">
</picture>

**Replay is read-only. Shadow Mode affects live traffic.** Shadow Mode can let actions run that policy would otherwise queue or deny. Keep it off for the controlled trial. See [policy review and replay](docs/reference.md#policy-review) for coverage and limitations.

<details>
<summary>See missing permissions, version history and independent approval</summary>

The overview flags a managed role with no grants. Select a topic to read the current policy, inspect the raw YAML or compare and restore previous versions. Agent access edits, restores and incident follow-ups share the draft editor.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policy-overview-dark.png">
  <img alt="Policy overview with a missing grant for qa-reviewer, focused policy topics, version history and raw source." src="docs/images/policy-overview-light.png">
</picture>

A policy proposal is itself a critical action. Here, a second administrator can review the exact change to a daily budget. Eligible single-admin installations can activate directly with a recorded reason. Incident proposals, gateway deployments and tenants with project restrictions require independent review.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policy-change-dark.png">
  <img alt="A critical policy change awaiting another administrator, with the daily model budget changing from 10 dollars to 8 dollars." src="docs/images/policy-change-light.png">
</picture>

</details>

### Review the exact pull request

A plan review belongs to one plan revision. A merge proposal identifies the repository, PR number, base and reviewed commit. When the branch moves, the reviewer must check the new commit. The inspector puts failing checks first and flags files outside the approved plan. Open patches, logs and screenshots when needed.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pull-review-dark.png">
  <img alt="The PR inspector shows a changed commit, a failing CSV test and one file outside the approved plan." src="docs/images/pull-review-light.png">
</picture>

To return the PR, write what needs to change and choose **Request changes**. The merge leaves Inbox. The case shows **Changes requested** until a revised commit arrives. Follow its review there. **Reject** with a blank note declines the merge without requesting a revision.

You can also open **Leave pull request feedback** on the case while a review is pending. A comment alone leaves the decision open. If GitHub previously accepted only a comment, **Use earlier feedback** fills in the text for you to review before submitting a [change request](docs/reference.md#decision-readiness).

If an automated review stalls, lacks the `pr.review` grant or flags findings on the current commit, the case surfaces the blocker with direct recovery controls (**Grant `pr.review`**, **Run reviewer now**, **Revise PR with implementer** and **Queue merge for approval** once reviewed). When only an automated reviewer requested changes and no human requested changes on that commit, an approver can either start a revision or choose **Approve this commit (override automated review)** to record an audited override and unlock merge queueing. Human change requests remain non-overridable until a new commit is pushed.

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="docs/images/pr-recovery-phone-dark.png">
  <source media="(max-width: 600px)" srcset="docs/images/pr-recovery-phone-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pr-recovery-dark.png">
  <img alt="Case TT-41 shows automated review findings on PR #17 with a direct button to revise with the implementer and an audited human override option." src="docs/images/pr-recovery-light.png">
</picture>

**Authorize merge** decides the separate merge action. For [protected repositories](docs/decisions/0040-reviewed-merge-targets.md), Trimtab requires trusted GitHub checks and independent formal approval for the exact commit. An agent report or a comment alone cannot satisfy that gate. Keep GitHub branch protection enabled.

<details>
<summary>Track verified delivery after merge</summary>

Projects can finish at merge or use a [separate release feed](docs/reference.md#release-evidence). CI identifies the tested source commit, artifact digest and environment. With [Docker staging](docs/pilot-runbook.md#docker-staging) enabled, a person approves each version switch and Trimtab records the engine's health result. Recovery requires a linked incident and separate approval. Ticket closure and reporting mail wait for delivery. The clarifier can still ask questions earlier.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/delivery-dark.png">
  <img alt="A merged case with the verified staging event expanded to show the commit and artifact digest." src="docs/images/delivery-light.png">
</picture>

</details>

### Configure agents and automation

**Agents** separates managed roles from external clients. Inspect assignments, missing permissions and the full scope of a bulk model change. Managed host-workspace runs keep `.git` read-only inside the agent sandbox (including Codex on Windows) and commit edits in their assigned PR worktree through Trimtab's run-scoped `git_commit` MCP tool before proposing `git.push`. Trimtab automatically estimates [managed Codex run costs](docs/reference.md#agent-runs) for supported models, including GPT-6.3 Astra. You can override the rates. In **Settings → Pipeline**, preview a sample event before relying on a rule. Here, queuing a plan selects the reviewer and version 3 of the engineering guidelines. Previewing starts no run and creates no proposal.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/pipeline-preview-dark.png">
  <img alt="Pipeline preview for action.queued with type plan.propose, the matching review rule and the versioned context pack." src="docs/images/pipeline-preview-light.png">
</picture>

<details>
<summary>Inspect runtime assignments and proposed role improvements</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-assignments-dark.png">
  <img alt="Agents shows open runs above registered roles, assigned models, external clients and access controls." src="docs/images/agent-assignments-light.png">
</picture>

Open a role to see its track record. Repeated amendments and rejections can become a proposed change to its instructions. Review the linked cases and Markdown diff before applying it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/role-improvements-dark.png">
  <img alt="Two amended mail proposals support a pending instruction change to clarify the reporting period." src="docs/images/role-improvements-light.png">
</picture>

</details>

### Contain incidents and recover

Use the top bar to pause the pipeline or halt work. **Incidents** links the affected cases and records who paused what. Resolving an incident leaves containment in place by default. Review held actions separately before resuming. A postmortem can lead to a linked policy proposal.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/incident-dark.png">
  <img alt="A contained repeat-message incident with the affected case, an investigation note and an unchecked option to resume the agent." src="docs/images/incident-light.png">
</picture>

<details>
<summary>Preview a rollback and verify the audit trail</summary>

In **Actions & Undo**, review recovery in the order it would run. Closing a draft PR and restoring a branch are different from sending a retraction. The original email stays delivered. Rolling back pauses the case pipeline and proposes the available steps, newest first.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-undo-dark.png">
  <img alt="Rollback preview distinguishes restores from a compensating email and shows the reason and retraction fields." src="docs/images/case-undo-light.png">
</picture>

**Audit log** shows verification time, chain coverage and external anchor status. Viewers share incremental checks between scheduled full scans. Use **Verify full history** for a fresh scan. **Reports** links scoped results to the underlying events and offers HTML and PDF exports.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/audit-log-dark.png">
  <img alt="Audit log with 348 verified entries, the latest external anchor, filters and searchable event summaries." src="docs/images/audit-log-light.png">
</picture>

</details>

## Make it yours

Start with **Settings → Overview → Set up a project**. The checklist links to missing repository, runtime, agent, policy and test-case setup. Use [`.env.example`](.env.example) for installation settings and [the installation guide](docs/installation.md) for HTTPS, backups, upgrades and restart behavior.

If a connector loses a reply, open the case’s **Actions & Undo** tab and [check the provider outcome](docs/shared-setup.md#check-an-uncertain-action) before proposing a replacement. Trimtab retries failed notices and artifact indexing separately.

<details>
<summary>See a project with one setup step remaining</summary>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/project-checklist-dark.png">
  <img alt="Project checklist prompting the administrator to assign a workspace role with repository access and a ready runtime." src="docs/images/project-checklist-light.png">
</picture>

</details>

| Task | Where to start |
| --- | --- |
| Define permissions | Review [the default policy](policies/default.yaml). After initialization the active version lives in Postgres. Use **Policy** to propose changes. |
| Add people | Assign [tenant roles](docs/reference.md#people-and-roles) in **Users**. Set email preferences and [verify Slack or Teams](docs/reference.md#chat-ownership) in **Account**. After upgrading through migration 047, verify any previous chat links again. T3 decisions use the console. |
| Connect systems | In **Settings → Integrations**, test and save separately. Configure GitHub, SMTP/IMAP or [n8n](docs/pipeline.md). Check the **Action Catalog** for each type's execution mode. |
| Connect a workflow | In **Settings → Workflows**, map a sample, check delivery and download the [n8n templates](docs/shared-setup.md#workflow-owner). |
| Require real effects | Set `TRIMTAB_REQUIRED_REAL_ACTIONS` to a comma-separated list such as `mail.send,git.push`. A missing required connector holds affected work. Internal plan actions remain available. |
| Choose runtimes | Configure [managed runs](docs/reference.md#agent-runs) with Claude Code, Codex CLI or Gemini CLI. Assign models, set sandbox limits and publish versioned context packs. |
| Connect an external agent | Register it in **Agents** and save its one-time token. Use [MCP](docs/agents/claude-code.md) at `http://127.0.0.1:4100/mcp` or the [REST API](docs/reference.md#api). |

**Before connecting a service**, review the recipient and fields in **Settings → Integrations**. A connection test can send saved credentials. Read [what Trimtab stores and shares](docs/data-handling.md) for model access, exports, retention and key rotation.

**Before a company trial**, read the [pilot runbook](docs/pilot-runbook.md) and [open acceptance checks](docs/development-plan.md). Projects can share a tenant with repository grants. Use separate tenants for independent administrators, policy or audit custody. The identity gateway, isolated runtime and staging delivery integrations still need validation in the target environment. The trial keeps final merges in GitHub and production deployments in existing CI/CD.

## Learn more

[Concepts](docs/concepts.md) · [Architecture](docs/architecture.md) · [Decisions](docs/decisions/README.md) · [End-to-end demo](docs/demo.md) · [Performance measurements](docs/capacity.md) · [Contributing](AGENTS.md)

| Command | Purpose |
| --- | --- |
| `npm run build` then `npm start` | Serve the built console and API together on port 4100. Stop the development server first. |
| `npm run check` | Run lint, type checks, unit tests and integration tests. Start Postgres and GreenMail first. Tests reset the disposable database named by `DATABASE_URL_TEST`, which must end in `_test`. |
| `npm run test:browser` | Build and test the console in Chrome at desktop and phone widths in both themes. See [usability checks](docs/usability.md). |
| `npm run test:activity` | Measure how fast open console views pick up worker reports using the disposable test database. |
| `npm run test:n8n` | Exercise the workflow templates in a [network-isolated n8n container](docs/pipeline.md). |
| `npm run test:orchestration` | [Replay one implementation ticket](docs/workers.md#rehearse-the-implementation-workflow) through the n8n and direct API paths. Resets the disposable Postgres test database. |
| `npm run test:isolation` | Rehearse a governed push and draft PR on an internal Docker network. Requires a [local image by digest](docs/pilot-runbook.md#isolated-jobs) and resets the test database. |
| `npm run test:staging` | [Rehearse promotion, failed health and incident recovery](docs/pilot-runbook.md#docker-staging) with disposable Docker containers. Requires a local Node image by digest and resets the test database. |
| `npm run package:windows` | Build the [shared server ZIP](docs/shared-setup.md#server-owner), the Windows desktop pairing tool and both checksums. |
| `npm run test:package` | Check the extracted server against the disposable test database after packaging. |
| `npm run test:handover` | Rehearse [Windows setup and recovery](docs/installation.md#windows-package-checks) with local Docker, HTTPS and two Chrome sessions. |
| `npm run test:recovery` | [Back up, restore and upgrade](docs/installation.md#7-backups-and-checks) two synthetic tenants from an earlier Git revision. Needs Git history, tar and the local Docker image `postgres:17-alpine`. |
| `npm run screenshots` | Build the console and regenerate the light and dark README screenshots using local fixtures. Both browser commands support `CHROME_PATH` for a custom Chromium executable. |
| `npm run trimtab -- --help` | List [CLI commands](docs/reference.md#command-line) for agents, people, policy, audit and tenants. |
