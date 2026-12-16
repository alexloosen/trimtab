# Reference

How Trimtab works in detail, and every command, setting and route. For a first look and the setup, start with the [README](../README.md).

- [Project access](#project-access)
- [Command line](#command-line)
- [Inbound mail](#inbound-mail)
- [Policy](#policy)
- [Agents](#agents) and [agent runs](#agent-runs)
- [Pipelines](#pipelines)
- [Execution](#execution)
- [Stopping things](#stopping-things)
- [Undoing](#undoing)
- [Incidents and postmortems](#incidents-and-postmortems)
- [People and roles](#people-and-roles), [approving by email reply](#approving-by-email-reply)
- [Tenants](#tenants)
- [Reports](#reports)
- [API](#api)
- [Audit log](#audit-log)

## Policy review

Use `POST /api/policy/check` as an auditor or higher with `agentId`, `type` and `target`. This read-only endpoint validates the target against the catalog and never submits it. The catalog includes target schemas. A returned rating describes policy eligibility only. Check holds, missing context, guardrails and execution mode separately.

The console passes positive integer `replaces` to policy proposals, incident policy proposals and restores. A stale base returns 409. Replay reports `incompleteCount` and up to 100 incomplete examples separately from compared actions. See [ADR 0038](decisions/0038-policy-review-and-replay.md).

## Project access

`TRIMTAB_PROJECT_ACCESS` is optional deployment JSON keyed by tenant ID. See [Configure two projects](pilot-runbook.md#configure-two-projects) for the format, allowed operations and rollout steps. The role table and API permissions below describe the default tenant. In a restricted tenant the [access matrix](pilot-runbook.md#authority) further limits those roles.

- Login and `GET /api/auth/session` return `user.projects` for restricted tenants. Its `tenantWide` flag identifies named, active tenant administrators. Its `repositories` object maps repository names to effective roles. Tenant configuration, aggregate reports and tenant-wide audit access require a named administrator. Project members can request `GET /api/audit?caseId=<uuid>` for their own cases.
- `POST /api/cases` accepts `repository` in a restricted tenant. A scoped caller with one writable repository may omit it. A named tenant administrator can omit it to create unbound work. Only named tenant administrators can see unbound cases, including older work. Reusing an `externalRef` finds a case within the same repository. The repository cannot change.
- Case and action lists and detail responses identify bound work with `repository`. Lists filter before applying limits. A caller without the necessary permission gets 403. A caller who can access that kind of work in another repository gets 404 for an inaccessible ID.
- For operations requiring two people, `firstApprovalBy` starts at `null`. The first `POST /api/actions/:id/approve` records `action.approval_recorded` and returns a queued action with the voter's ID. Another eligible person must approve the same revision. Duplicate votes and stale revisions return 409. An amendment clears the vote. One rejection ends the request. The console is the only supported decision channel for these tenants.

## Command line

On Windows, if PowerShell refuses to run `npm` ("running scripts is disabled"), use `npm.cmd` or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.


| Command | Purpose |
|---|---|
| `npm run build` then `npm start` | Run Trimtab: one process serves the API and the console at http://127.0.0.1:4100, migrates the database on start, and restarts when an admin presses **Restart now** on the Setup page ([ADR 0033](decisions/0033-one-process-that-restarts-itself.md)) |
| `npm run dev` | For working on Trimtab: API server and console with hot reload, the console on http://127.0.0.1:5173. Not next to an installed service, which already has port 4100 |
| `npm run check` | Lint, typecheck and run the standard tests. They use GreenMail and the disposable Postgres database named by `DATABASE_URL_TEST`, ending in `_test`. |
| `npm run test:recovery` | Populate an earlier build, restore and upgrade two tenants in temporary local Postgres containers. Requires Git history, tar and `postgres:17-alpine`. |
| `npm run demo:seed` | Add the demo cases again (new ones on every run; agents only once) |
| `npm run trimtab -- agent add <id> --description "…"` | Register an agent and print its token, once |
| `npm run trimtab -- agent list` · `pause <id> --reason "…"` · `resume <id>` · `rotate <id>` | Manage agents; `rotate` issues a new token and invalidates the old one |
| `npm run trimtab -- halt --reason "…"` · `resume` · `pipeline pause --reason "…"` · `pipeline resume` | The kill switches, also when the console is down |
| `npm run trimtab -- user add <id> --name "…" --role <role>` | Create an account and print its password, once |
| `npm run trimtab -- user list` · `role <id> <role>` · `disable <id>` · `enable <id>` · `reset-password <id>` | Manage accounts without the console, e.g. to recover access |
| `npm run trimtab -- audit verify` | Verify the audit log's hash chain and its anchors, exit code 1 if broken |
| `npm run trimtab -- audit anchor` | Anchor the newest entry now |
| `npm run trimtab -- policy check` | Validate the policy file and print its version |
| `npm run trimtab -- policy status` · `history` · `export [<file>]` | Compare the active policy with the file, list its versions, write it out |
| `npm run trimtab -- policy propose --reason "…"` | Propose the policy file as a change, approved by someone else in the console |
| `npm run trimtab -- policy activate --reason "…"` | Make the policy file the active policy at once (setup and recovery) |
| `npm run trimtab -- pipeline check` | Validate the pipeline file against the known events and roles |
| `npm run trimtab -- db migrate` | Apply pending migrations, to the shared schema and every tenant; the server also does it on every start |
| `npm run trimtab -- db backup <new-directory> <container>` | Check every tenant offline and write a Postgres dump and authenticated manifest into a new directory. Set `DATABASE_URL` explicitly. |
| `npm run trimtab -- db rehearse <directory>` | Authenticate a backup, restore to a fresh local Postgres container, verify, migrate, verify again and remove the container. Ignores `DATABASE_URL`. |
| `npm run trimtab -- db verify-recovery <directory>` | Check the offline, migrated installation at the explicit `DATABASE_URL` against the backup without changing it. |
| `npm run trimtab -- tenant add <id> --name "…"` · `tenant list` | Add a tenant with its own schema and audit log ([ADR 0021](decisions/0021-tenants-as-schemas.md)). Tenant-specific commands use `--tenant <id>` or the default tenant. |

Database commands cover the whole installation. The three [recovery commands](installation.md#7-backups-and-checks) require the existing settings key and independent anchors. They print JSON on success and exit with a nonzero status on failure. The database dump contains sensitive data. Protect it separately from the key and anchor history.

Configuration via environment variables or `.env`, see [.env.example](../.env.example).

## Inbound mail

Trimtab can watch a mailbox: every new mail opens a case, and replies are filed into the case they answer (by their `In-Reply-To`/`References` headers, or `[TT-<number>]` in the subject). The case page shows the conversation, and agents read it with the `case_messages` tool. Message bodies are stored with the case, not in the audit log, which only keeps sender, subject and a hash ([ADR 0009](decisions/0009-inbound-mail-and-conversations.md)).

To try it locally against the GreenMail container, add to `.env`:

```
TRIMTAB_IMAP_HOST=127.0.0.1
TRIMTAB_IMAP_PORT=3143
TRIMTAB_IMAP_SECURE=false
TRIMTAB_IMAP_USER=support
TRIMTAB_IMAP_PASSWORD=support
TRIMTAB_MAIL_POLL_SECONDS=10
```

Then send a mail to `support@trimtab.test` over GreenMail's SMTP port `127.0.0.1:3025` (any mail client or `Send-MailMessage`); within a poll interval it appears as a case. For a real mailbox, use its IMAP host with TLS (`TRIMTAB_IMAP_SECURE=true`, port 993) and an app password.

A team whose requests don't arrive by mail (e.g. an n8n pipeline working on tickets) still needs a mailbox for [approving by email reply](#approving-by-email-reply). With `TRIMTAB_MAIL_CASES=off`, Trimtab only takes the replies to its notifications from that mailbox; every other mail opens no case and stays unread for the people who share it.

## Policy

[`policies/default.yaml`](../policies/default.yaml) maps action types to risk tiers and each tier to a decision:

```yaml
tiers: { T0: allow, T1: allow, T2: queue, T3: queue }
rules:
  - match: mail.send          # * matches one dotted segment, ** any number
    tier: T2
    reason: Reaches the customer and cannot be taken back.
```

Rules are checked top to bottom and the first one that applies wins; a rule can override its tier's decision (e.g. `decision: deny`). Anything no rule covers falls back to `fallback`. A rule can also apply to one agent, or to some targets only, so it must come before the general rule for its type:

```yaml
  - match: mail.send
    agent: clarifier                # only this agent's proposals
    target: { to: "*@example.com" } # only to these addresses ("*" matches any characters)
    tier: T2
    decision: allow
    reason: Its follow-up questions to this customer were approved unchanged ten times in a row.
```

`policy check` warns about rules that never apply because an earlier rule always does.

Two more sections decide per agent ([ADR 0007](decisions/0007-capabilities-and-budgets.md)):

```yaml
agents:                         # what each agent may propose; an agent missing here may propose nothing
  implementer:
    may:
      - git.push: { branch: "agent/*" }   # only to its own branches
      - pr.comment
budgets:                        # limits per agent
  - match: mail.send
    max: 20
    per: hour                   # or day
    onExceed: queue             # or deny
    reason: A burst of customer mails points to a loop or a misunderstanding.
  - usd: 3                      # model cost of agent runs
    per: run                    # or hour, day
    reason: A single step of the pipeline costs well under a dollar.
```

Budgets are counted inside the proposal's transaction, so proposals at the same moment can't outrun one together. A cost budget stops a run at its limit and starts no run once an agent's budget for the hour or day is spent ([ADR 0016](decisions/0016-hard-budgets.md)). The pipeline file adds a daily limit for all its runs (`maxUsdPerDay`); beyond it the pipeline pauses itself and opens an incident.

Circuit breakers say what Trimtab treats as abnormal ([ADR 0015](decisions/0015-circuit-breakers-and-incidents.md)). One that trips stops what it names (the agent by default, or `pause: pipeline` / `halt`) and opens an incident:

```yaml
breakers:
  - name: same-action-again
    when: repeat                # the same type, target and payload again; also rejections, failures, cost
    count: 3
    minutes: 30
    reason: The same action proposed three times in half an hour points to a loop.
```

A `repeat` breaker is checked inside the proposal, so the action that trips it is held for a person; the others watch the audit log for rejections, failed executions and run cost. Each check can only make the decision stricter: rule, then capability, then budgets, then breakers. The policy's version is its id plus a hash of its source, and it is recorded with every decision and every trip.

The file only seeds the policy ([ADR 0018](decisions/0018-policy-versions-in-the-database.md)): on the first start, the server activates it as the first version, and from then on the database says which policy applies. The Policy page lists every version with who activated it, why, and what it changed. Changing the policy is itself a critical action ([ADR 0019](decisions/0019-policy-changes-as-actions.md)). An admin proposes a new version on the Policy page, where an editor shows what changes as they type, or proposes the edited file with `npm run trimtab -- policy propose --reason "…"`. The change waits in the inbox as a T3 `policy.change`, with the diff against the version it replaces. Another person must approve it: whoever proposed or changed a T3 action can't approve it, but may reject it to withdraw it. Once approved, Trimtab activates the new version, and running servers apply it to the next decision without a restart. A change fails if another version was activated in the meantime. A policy that would rate `policy.change` below T3 or let it through without a person is refused, so the policy can't lower the bar for changing itself. **Trust ramp** ([ADR 0020](decisions/0020-track-record-and-trust-ramp.md)). Each agent's page shows its track record per action type: how often people approved its actions unchanged, amended, rejected them, and how often they failed, were undone or ended up in an incident, plus the current streak of clean approvals in a row. The policy's `trustRamp` section says which types can earn trust and after how many:

```yaml
trustRamp:
  - match: mail.send
    after: 10
    reason: Its mails have shown they don't need a person's check each time.
```

Once a streak is long enough, Trimtab proposes a policy change that adds a rule letting that agent's actions of that type through. The proposal shows the track record and only the new rule in its diff, and a person approves it like any other policy change. An amendment, rejection, failure, undo or incident ends a streak, and a rejected proposal comes back only after a new one. T3 actions never earn trust.

**Role improvements.** On each agent's page (`GET /api/agents/:id/improvements`), Trimtab analyzes recurring human amendments and rejections per action type, surfaces the amended fields, human comments and linked example cases, and lets approvers draft a concrete `## Learned guidelines` diff for `agents/roles/<id>.md` (`POST /api/agents/:id/improvements`). Applying a proposal requires admin approval (`POST /api/role-improvements/:id/approve`), which validates and saves `doc:role:<id>` through live-reloaded settings and records `role_improvement.proposed` / `role_improvement.approved` / `role_improvement.rejected` in the audit log.

**Chat approvals.** Configure separate webhook URLs and signing secrets per tenant (`TRIMTAB_SLACK_WEBHOOK_URL`, `TRIMTAB_SLACK_SIGNING_SECRET`, `TRIMTAB_TEAMS_WEBHOOK_URL`, `TRIMTAB_TEAMS_SIGNING_SECRET`). Approvers [verify their own accounts](#chat-ownership). Eligible T2 cards accept signed decisions at `POST /api/integrations[/<tenant>]/slack/interact` or `teams/interact`. The audit entry records the authenticated person and channel. T3 cards link to the console. The identity gateway and restricted projects disable external decisions.

**Shadow Mode & policy replay simulator.** Set `TRIMTAB_SHADOW_MODE=on` (and optionally `TRIMTAB_SHADOW_MATCH=mail.*,ticket.*`) to onboard existing agent workflows in observe-only mode: matching actions run while `action.evaluated` records `shadowed: true` with what Trimtab would have queued, denied, or tripped (`policy.change`, `workflow.write` and `halt` are never shadowed), summarized at `GET /api/policy/shadow-report` and on the **Policy** page. Before proposing or activating a policy change, admins can dry-run any draft YAML against up to 500 recent historical actions via `POST /api/policy/simulate` or directly inside the **Policy Editor**.

**Payload guardrails.** The Action Gateway deterministically scans outbound actions (`mail.send`, `mail.draft`, `pr.open`, `pr.comment`, `pr.review`, `issue.comment`, and all `n8n` webhooks, or custom patterns in `guardrails.match`) on both `propose` and `amend` for leaked secrets (AWS/GitHub/OpenAI/Anthropic/Google/Slack/Trimtab tokens, JWTs, PEM private keys, Bearer headers) and checksum-validated PII (Luhn credit cards, IBANs, SSNs, plus `guardrails.customPatterns`). By default secrets are denied (`limitedBy: 'guardrail'`) and redacted before anything is written to Postgres or the audit log, and PII escalates to `T3`. Configure `guardrails:` in policy YAML to adjust `secrets` / `pii` (`deny`, `escalate`, or `off`).

With `TRIMTAB_PROJECT_ACCESS` configured for a tenant, both categories always deny across all action types. Edits are checked again. A denial stores a filtered proposal or refuses the edit. Outside restricted tenants, escalation retains the actionable input for review. Credential fields, credential assignments, private keys and URL user information are also recognized. [Data handling](data-handling.md) covers limitations and retention.

For setup and recovery, `npm run trimtab -- policy activate --reason "…"` activates the file at once, recorded as `system:cli`. The server's log and `policy status` say when the file and the active policy differ.

## Agents

Every agent is registered and proposes actions with its own bearer token. The audit log records the agent the token belongs to; a request body cannot claim another identity.

Admins register agents in the console under **Agents**, or with the CLI:

```powershell
npm run trimtab -- agent add clarifier --description "Asks customers follow-up questions"
```

The token is shown once and only its hash is stored. The console can also record what the agent runs on, a runtime and a model picked from that runtime's common models or typed; for an agent that connects with its own token this is a record for people, while for a role Trimtab starts (below) it decides what Trimtab starts it with.

**Over MCP** (Claude Code, Codex CLI, Gemini CLI, the Agent SDK, any MCP client): connect to `http://127.0.0.1:4100/mcp` with the header `Authorization: Bearer <token>`. The agent gets one tool per action type (`mail_send`, `ticket_create`, …) plus `open_case`, `action_status`, `case_actions`, `case_messages` and `case_pull_requests`; managed host-workspace runs that write code also receive `git_commit` so sandboxed agents can commit changes in their assigned worktree without write access to `.git`. Each tool's description says what the policy does with it. Step-by-step setup, including how to keep the agent from bypassing Trimtab: [docs/agents/claude-code.md](agents/claude-code.md).

**Over REST**, for integrations without MCP (e.g. n8n):

```powershell
$headers = @{ Authorization = "Bearer tt_…" }
$body = '{"caseId":"…","type":"mail.send","target":{"to":"customer@example.com"},"payload":{"subject":"…","body":"…"},"reason":"…"}'
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4100/api/actions -Headers $headers -ContentType application/json -Body $body
```

A paused agent's token is refused (`403`) until it is resumed; an unknown or rotated token gets `401`.

### External run reports

Use `GET /api/external-runs/capabilities` with the registered agent token before opening a case or locking a ticket. The current response is `{ "version": 2, "reporterId": "ticket-worker", "stepClaims": 1, "workerCommands": 1, "proposalKeys": 1 }`. Check the expected reporter as well as the version. Reporting v2 requires migrations 039 and 040. [Step claims](#external-step-claims) require migration 041 and `stepClaims: 1`. Older servers can omit a capability or return 404.

The [worker guide](workers.md) covers registration, n8n helpers and direct clients. A registered agent can add `X-Trimtab-Worker: default/ticket-worker` to require a matching tenant and agent. This assertion cannot grant privileges. The helpers check capabilities before work and send the assertion on every request.

`POST /api/cases/:id/external-runs` takes a complete observation from a registered agent token. The token selects the tenant and reporter. Human sessions and managed run tokens cannot report. The first accepted report binds the execution to that reporter and case. See the [n8n examples](pipeline.md#report-external-activity) and [ADR 0043](decisions/0043-external-run-reports.md).

| Field | Contract |
|---|---|
| `executionId` | Required. Unique within the tenant. Up to 128 ASCII letters, digits, dots, underscores, colons or hyphens, beginning with a letter or digit. |
| `externalRunId` | Optional UUID of an existing attempt. Supply the returned ID on later reports to reject a mismatched execution or attempt. |
| `attempt` | Required positive integer up to 2147483647. Increase only after the previous attempt ends. |
| `sequence` | Required positive integer up to 2147483647. Begin each attempt at 1, then increase on each new confirmation. Gaps after the start are allowed. |
| `status` | Begin with `running` or a standalone `skipped`. Progress can alternate between `running` and `waiting`. Terminal outcomes are `succeeded`, `failed`, `cancelled` and `skipped`. |
| `reportedAgent` | Optional agent label using the agent ID format. Omit for workflow-only reports and skips. The authenticated reporter remains the audit actor. |
| `stage` | Optional label of up to 80 letters, numbers, spaces, dots, underscores, slashes or hyphens. Start with a letter or number. |
| `skipReason` | Required only for a skip. Up to 64 lowercase ASCII letters, digits or underscores, beginning with a letter. |
| `details` | Optional object with the fields below. Omit unknown measurements. |

All fields inside `details` are optional.

| Field | Contract |
|---|---|
| `workflowId` | Up to 128 ASCII letters, digits, underscores or hyphens. Once supplied, repeat it on every snapshot of this attempt. With a configured n8n instance and an execution ID such as `n8n:842`, the server builds a link to the execution. |
| `runtime`, `model` | Labels up to 64 and 128 characters respectively. Start with an ASCII letter or digit. Later characters may also include dots, underscores or hyphens. Model names may include slashes and colons. |
| `durationMs`, `costUsd` | Nonnegative elapsed milliseconds (integer) and measured US dollars (number). Zero means measured zero. |
| `summary` | A short outcome, up to 2,000 characters on input. The server scans the full text, replaces detected sensitive content with `[redacted]` and keeps up to 500 characters. Never send raw logs or secrets. |

Returns `200` with `recorded` and `id`. A new snapshot returns `true` and the attempt UUID. Repeating the current snapshot or sending an older sequence returns `false` and the same ID without changing the audit log or confirmation time. A superseded attempt returns `false` and a null ID. Invalid fields, extra properties and detected sensitive labels return `400`. A different reporter gets `403`. A case outside the credential's tenant is unknown (`404`). A changed current sequence, a different case for a known execution or an invalid transition returns `409`.

Pass the UUID as `externalRunId` on `POST /api/actions` or `POST /api/cases/:id/verifications` while the attempt is running or waiting. Both require the original reporter on the same case. A different case, token owner, human or managed job gets `403` and a finished attempt gets `409`. Linked verification summaries use the same redaction and storage limit. Only submit evidence for checks that actually ran.

`GET /api/cases/:id/external-runs` returns the case's open attempts and ten most recent terminal attempts, newest confirmation first. It also retains the last non-skipped outcome if it falls outside those ten. Each snapshot adds `id`, `caseId`, `reporterId`, `startedAt`, `lastConfirmedAt`, `actionIds`, `verificationIds` and, when available, `executionUrl`. Times reflect receipt by Trimtab. Missing labels and the start time of a standalone skip are null. Every accepted change appears in Timeline as `external_run.reported`.

### Case activity

The console shows the case status and each running step above the title on Home, Cases, Agents and every case tab. The default Cases view puts running work first. A managed job needs a tracking controller. An external attempt needs a fresh running report. A workflow with no reported agent carries a **Workflow** label. Stopping, waiting, superseded and unconfirmed attempts stay still. **Motion** remembers a browser preference and otherwise follows the system's reduced motion setting. It never sends a worker command.

Home, Cases and Agents refresh `GET /api/cases` every three seconds. The response includes the 100 most recently active cases plus older cases with an open attempt, a paused pipeline or a held step. `lastActivityAt` considers case creation, action updates, managed run transitions, PR updates and accepted external confirmations. Skips and duplicate reports never move a case.

- `latestRun` contains the managed run ID, agent ID, status, timestamps, requested runtime and model, `startedBy`, `trigger` and stage of its own pipeline trigger, or null when no managed run exists. Running managed jobs include `runnerState` in the summary and case run list. Values are `tracking`, `stopping` and `unconfirmed`. Controller presence does not verify model progress.
- `heldSteps` lists steps with a current [hold](#hold-new-starts). `pipelinePaused` refers only to the built-in pipeline.
- `externalRuns` contains every open attempt and the last non-skipped outcome. Each entry identifies the reporter, execution, attempt, reported agent, stage, status and receipt times. The summary includes only `workflowId`, `runtime` and `model` from the last report's `details`. `executionUrl` uses the configured n8n origin when available.
- `delivery` has the same shape as `GET /api/cases/:id/delivery`. It includes `separate`, an optional `merged` object with `repo` and `number`, and ordered `events`. A confirmed merge can appear before any release event. Only the pinned CI feed advances [release evidence](#release-evidence).

The case list and `GET /api/cases/:id/external-runs` share an optional read-only `origin` for each attempt. A bound workflow returns `kind: "connection"` and its configured `name`. A grant with a source observation returns `kind: "reported"`, `trigger`, `scheduler` and `worker` from the first report of that attempt. These fields cannot identify a human requester. If evidence is absent the trigger stays unknown, even when another attempt on the same step has a known origin.

Expand the origin under the agent name to check who controls this run. **Managed by Trimtab** shows the recorded starter or pipeline rule. For an external run, **Reported by** identifies the authenticated agent. If the worker supports [Request stop](#worker-commands), follow its response on the case. Otherwise check or stop the execution at the source. A hold affects future starts on a participating step. The [work history](#work-history) records approvals and execution separately.

`GET /api/cockpit` adds up to eight `recentExternalRuns` with a terminal outcome, excluding skips. Home combines these with `recentRuns` from the managed runner and shows the most recent eight across both sources. The case header uses its detail feeds with the [same display rules](decisions/0046-case-activity.md).

**Contact lost** appears after four missed 15-second confirmations for a running external attempt. The elapsed time stops at the last report. Declared waits can last longer. Managed jobs show the time of the last recorded transition. **Console offline** indicates the browser or service connection was interrupted. Resources refresh on reconnect. Losing access clears previous results. Check the original execution before restarting or steering another run.

### Answered feature requests

Use the case status for the request, and the ClickUp status for the last observation of the linked task. A link like `clickup:csv42` starts with **Status unknown**. The case detail refreshes every three seconds. Only the server contacts ClickUp, through the configured n8n integration. **Last known** marks an observation at least five minutes old. An approver can use **Check ClickUp status** even after closure. A conflicting status or revision appears in **Needs attention**. Checking a ticket never changes its status.

An approver can select **Review earlier reply** to read the posted answer, recheck the original task and confirm that the feature is already available. **Propose closure** requests the displayed terminal status without another comment or assignment. It may execute immediately under policy. An old answer never qualifies automatically by its wording. Resolve pending work and review any unconfirmed effects first.

**Integration contract**

1. Use the same feature list for intake and the dedicated executor. Add `outcome`, `requestRevision` and `sourceVersion` to the `clickup.triage.reply` schema. The authenticated `triage` worker sends `kind: feature`, `outcome: already_implemented`, `assign: false`, a nonempty instructional `comment`, the positive request revision (default 1) and the version observed after intake tagging. Each version is `v` followed by the decimal ClickUp `date_updated`. The prefix keeps timestamp digits unambiguous during receipt redaction.
2. The real n8n reply executor returns `commentId`. Include `ticketVersion` from the final task read only if the pre-write version matched and the task ID, list, title and description stayed consistent. Skip reassignment. Report the external attempt's final outcome. Pending decisions, runs, pipeline triggers and unresolved effects defer closure.
3. Configure the authenticated n8n action `clickup.triage.close` at `/webhook/trimtab-clickup-close` with the shared header token and signing secret. It takes an empty payload and a target with `replyId`, `taskId`, `listId`, `requestRevision`, `version` and `closeStatus`. Keep undo and read-only flags off. Only Trimtab can propose this action through the verified path. Grant the capability only to `trimtab`. Start with a queued policy rule. To allow automatic execution after qualification, use an explicit rule such as `{ match: clickup.triage.close, tier: T2, decision: allow, reason: Close verified answered requests. }` before broader matches. Keep the reply's own approval rules and [delivery gates](#release-evidence).
4. The dedicated workflow handles `event: observe` with just `target.taskId` and no write. Return `taskId`, `listId`, `version`, `requestRevision`, `status`, boolean `terminal` and `closeStatus`. Use the one list status of type `closed` or null when ambiguous. Validate the configured list. On `event: execute` require the action ID, read the ticket again and compare every target field before changing its status. Skip a ticket already closed. Reject unknown events. Trimtab requires a separate terminal read for the same ticket, list, revision and target status.
5. Test a synthetic request on an isolated list first. Confirm the instructions, one comment, no reassignment, one status transition, the final read and a single audited case closure. Repeat with a changed request and a rejected proposal. A missing executor, missing mapping, simulated effect or unresolved response keeps the case open. Review a failure in **Actions & Undo**. If the result is uncertain, check the ticket and reconcile the original attempt before replacing it. To suspend new automatic closures, return the rule to queue and inspect already authorized actions.

The case response includes optional `ticket` with `confirmedAt`, `ticketIssue`, `resolution` with reason, time and action ID, and `requestRevision` after reopening. Case summaries include the last `ticketClose` on this revision. **Reopen case** preserves the audit trail and leaves ClickUp unchanged. Update the ticket and its **Implementation revision** before starting new work. Earlier replies and receipts cannot close the new revision. See [ADR 0065](decisions/0065-case-resolution.md).

### Ticket attention

**Cases → Needs attention** uses the caller's project access. Home groups active workers by ticket and links directly to the oldest pending decision. Multiple reports on the same role or claimed step warn of possible duplication. A reviewer alongside an implementer appears as parallel review. The indication cannot identify an unreported role or determine whether the work was intentional.

`GET /api/cases` includes `attention.nextDecisionId`, `failedChecks` and `cost` for each case. The list retains outstanding decisions and open cases with failed checks beyond the recent page. A newer passing result replaces an earlier failure for the same attempt, reporter and verification kind. Superseded attempts stay in history. Open failures, missing confirmations and holds remain visible while other work continues.

Cost is a subtotal in USD across started managed runs and external attempts, including earlier revisions. Each contributes at most one measurement. Standalone skips and queued jobs have no start. An explicit zero counts as measured. Missing values stay unknown. `incomplete` is true while work is active or a started run lacks a measurement. These figures cannot account for activity outside reporting coverage.

The case's **Workflow roles** separates observed starts, reporting channels, pipeline triggers and configured executors. `GET /api/cases/:id/actions` adds `configuredExecutor` for current routing. Execution evidence stays with the original attempt. The `outlook` in case history reports the last grant on each step, the repeat check for the same and a newer request, current control evidence and any unresolved effects. Eligibility still depends on the hold, source selection, access and the locked grant check.

### Work history

`GET /api/cases/:id/history` requires auditor access to the project. It returns `events` in ascending audit sequence order and `steps` for which Trimtab has granted at least one start on this case. Each event identifies its sequence, time of recording, kind, authenticated actor and subject. External stages include the reported agent, workflow, execution and attempt where known. Human decisions include the recorded reason or matching stored feedback when available. The console filters personal decisions by authenticated human ID.

The [projection](decisions/0059-case-oversight.md) omits repeated confirmations and skipped polls. Use **Audit Timeline** for all events, including policy evaluations, and **Runs & Pipeline** for operational evidence. The time shown is when Trimtab recorded the event. An upstream change that was never reported has no timestamp here.

The history includes `action.proposed` for direct proposals, managed runs, external attempts and operator commands. An `externalRunId` links the proposal to the execution even after it leaves the recent runs list. A managed proposal follows its action's `runId` to the requester or rule. An action created directly by a pipeline rule uses the matching trigger's action ID. A proposal alone cannot establish the launch time or trigger. The executor identifies the connector that carried out a write. For example, a real n8n execution means Trimtab called a webhook after authorization. The agent's original trigger can still be unknown.

On a reported grant, **Why this ticket?** explains the observed queue and label requirements. **What happens on the next poll?** under **Current activity** uses the most recent grant for the step and the current Trimtab hold. Labels may have changed since that observation. The reporter is authenticated. The scheduler, worker, trigger, runtime and model are reported observations.

### Worker commands

Use migration 049 and check for `workerCommands: 1` before opting in. The shipped policy queues `worker.stop` and `worker.release_lock` for approval. Existing policies keep their rules. Add only the required type to the internal `trimtab` agent's grants through the usual policy review. A human with project approval rights starts the request in [Current activity](images/worker-controls-light.png). The server binds the action to the original grant and records the requester, policy verdict, approvers and delivery separately.

On a winning [step claim](#external-step-claims), include `"controls": { "stop": true }` if the worker can reach a safe checkpoint. Add `"lockLabel": "busy"` only for a versioned blocking label whose source supports atomic conditional release. Each capability is optional and independent. Never advertise either on behalf of an unmodified worker. A new claim negotiates its own capabilities.

All paths below follow `/api/cases/:id/external-runs/:runId`. Use the UUID returned in `externalRunId`. The reporting identity comes from its registered credential. A managed run token cannot operate another worker.

| Method and suffix | Caller | Body or result |
| --- | --- | --- |
| `POST /commands` | Project approver | `{ "kind": "stop", "reason": "Check the selected branch" }` returns an action. A repair uses `kind: "release_lock"`, the reviewed source `version`, `holdVersion` and a reason describing checks. |
| `GET /command` | Original reporter | `command` is null or contains `actionId`, `runId`, `kind`, `state` and `changedAt`. A lock repair also names `label` and `version`. |
| `POST /receipt` | Original reporter | `{ "actionId": "…", "status": "acknowledged" }`. Acknowledge before reporting `confirmed`. Use `declined` only for a known refusal. Repeating the current receipt is harmless. |
| `POST /source` | Original reporter | `{ "version": 18, "labels": ["ready", "busy"] }`. Include the complete intersection with the grant's required and excluded labels. Versions are strictly increasing positive integers. Repeating the same snapshot changes nothing. |

**Stopping.** Check the command on ordinary report responses or poll the attempt directly. Match the attempt ID before acknowledging. Finish the current operation safely, stop all work for that attempt and confirm only after cleanup. A confirmed stop ends the attempt as cancelled. The final running report before handing off to another process must include `handoff: true`. If it returns a stop, honor it. Otherwise require a successful response for that run before proceeding. A later stop cannot cross this boundary. A missing reply leaves the result unknown. Retry a lost receipt with the same action ID and inspect the source before [manual reconciliation](#workflow-recovery).

**Repairing.** First pause new starts, verify the worker stopped and reconcile outstanding actions. The grant must have a failed or cancelled outcome. Expand **What happens on the next poll?** and compare the reported version, required label and blocking labels. A change to the hold or source invalidates an earlier proposal. Confirming a repair leaves the hold and all earlier claims intact. New starts stay blocked while an authorized release lacks an outcome.

Use a source that binds the lock to this ticket and attempt, changes a non-reusable version on every lock change and enforces conditional removal atomically. The [example worker adapter](../packages/connectors/src/conditional-lock.ts) expects a locally bound endpoint, strong numeric ETags and durable idempotency keys. Collect the acknowledged command, then send the returned receipt. A 204 confirms removal and a 412 declines the stale request. A timeout or any other result requires source reconciliation. Refresh the observation after a change. For plain labels without those guarantees, inspect the ticket at the source. Never implement this as a separate read and unconditional delete.

If a new observation arrives before acknowledgement, decline the stale command and review the new version. If a conditional removal already succeeded, confirm that command even if another poll has since reported a replacement. The receipt belongs to the reviewed lock version. Newer observations remain in place.

The command affects one attempt. A separate [hold](#hold-new-starts) blocks future starts. Neither control withdraws pending or authorized actions. Rejection, duplicate receipt, handoff and changed-source examples are covered by [the API tests](../apps/server/test/worker-commands.test.ts).

### Workflow recovery

Trimtab projects the current failure from the latest attempt and claim. A higher attempt or a later grant supersedes older work.
Skipped polls cannot do this. Superseded attempts remain available as history with `superseded: true`. Their late reports
cannot trigger a current alert or accept new action attachments. A claimed case and its assigned reference are retained.

An administrator can `POST /api/cases/:id/external-runs/:runId/confirm-stopped` with the reviewed `sequence` and a
12–500 character `evidence` note after verifying that the worker stopped and no effect took place.
Conflicting updates, superseded attempts and unresolved effects return 409. This records a cancellation and separate human evidence.
It preserves the last worker confirmation. An uncertain third-party write needs provider reconciliation. A failed guided write
can be cleared only when the ledger has no receipt. The original revision stays reserved.

The original external proposer can `GET /api/actions/:id/outcome`. The fields are `event` (`pending` or `finished`), `actionId`,
`type`, `status`, `decision`, `reason`, `result` and `error`. A read never reissues the action or records another decision.
An uncertain or manually checked attempt also includes `reconciliation`. Use the outcome endpoint after a callback and after a missed callback. Managed credentials cannot read this endpoint.

### Connector recovery

The action UUID identifies one effect. The `execution` object includes `connectorId` (nullable for older actions), `attemptId` (action UUID followed by a colon and the dispatch number) and `reconciliation`. The last field is `null` unless a failed action needs a check (`required`) or an administrator recorded the provider result (`observed` or `absent`). Checking for a receipt retains the attempt ID. n8n execution requests carry `Idempotency-Key` equal to the action UUID. Undo uses the undo UUID for that header and keeps the original UUID in `x-trimtab-action-id`. Workflows should deduplicate by the signed `actionId` or `undoActionId`.

For an unresolved attempt, `POST /api/actions/:id/reconcile` accepts `attemptId`, `outcome` (`observed` or `absent`) and a nonempty `note` up to 500 characters. Use a short description of the evidence without sensitive content. The first valid decision records the administrator, policy version and evidence in `action.reconciled`. A stale or already settled attempt returns 409. Guided writes require the [stopped workflow check](shared-setup.md#check-an-uncertain-action). No recovery request re-executes an action or changes a failed action to executed.

### Discovered workflow steps

The [operator guide](workers.md#discover-existing-steps) covers credentials, setup and recovery. Paths below use the `/api` prefix. Admin endpoints require tenant-wide administrator access. The two worker endpoints require the registered reporter's bearer credential. A per-run token cannot substitute for it.

| Method and path | Caller | Contract |
|---|---|---|
| `GET /workflow-steps` | Admin | Local `configured`, eligible real `actionTypes` and `links` with status, version, latest coverage, timestamps and case and action IDs. No n8n request. |
| `POST /workflow-steps/discover` | Admin | No input. Read accessible workflows from the configured endpoint. Return an array with `id`, `name`, `active`, `revision`, projected `nodes` and `unavailableNodes`. Each node carries its ID, identity fingerprint, name, suggested role and disabled flag. |
| `POST /workflow-steps` | Admin | Save a draft from `workflowId`, `revision` (the scan fingerprint), `nodeId`, `reporterId`, `step`, `mode` and, for `govern`, `actionType`. Other modes are `observe` and `control`. A trigger accepts only `observe`. |
| `POST /workflow-steps/:id/probe` | Reporter | No input. Check the credential and current parent. Return `verified`, `reporterId`, `step` and `revision`. A changed parent can be tested again after draining. This requires reactivation. |
| `POST /workflow-steps/:id/activate` | Admin | Pass the integer `version` of the tested connection. Check the same credential and definition before allowing starts. |
| `POST /workflow-steps/:id/start` | Reporter | Send `externalRef`, `title`, parent `workflow`, numeric string `execution` and a positive integer `requestRevision` for controlled or governed work. A fresh observation returns `observed` with a run. Repeats return `already_reported`. For controlled work only `start` with a run is a grant. |
| `POST /workflow-steps/:id/disconnect` | Admin | Pass the latest integer `version`. Retire the mapping locally even if n8n is unavailable. Reconnection requires a fresh selection. |

Use the returned `run` fields unchanged for the existing [report](#external-run-reports) and proposal endpoints. The execution key is `n8n:<parent execution>:step:<connection UUID>`. Reports begin at sequence 2 with attempt 1. Only a governed run can propose a write through this link. Supply its selected action type and one stable proposal key. The server applies policy, approval and execution checks as usual.

### Guided workflow API

The [connection guide](shared-setup.md) describes the forms and credential placement. The table uses paths below `/api`.
All agent calls require the assigned registered agent in the same tenant. Managed run credentials are refused.

| Method and path | Caller | Contract |
|---|---|---|
| `GET /workflows` | Admin | Mappings, connection status, last probe and report, known issues, observed event types and open work counts. |
| `POST /workflows` | Admin | `name`, `reporterId`, `reference`, `title`, optional `source`, up to eight `fields` and optional `write`. Store column names only. |
| `POST /workflows/:id/add-approval` | Admin | Add a `step` label, `revision` and `amount` column selectors, numeric `threshold` and `timeoutMinutes` (1–10080) to an idle Observe connection. |
| `POST /workflows/:id/probe` | Agent | No sample data. Verify inbound delivery before starting or after a credential change. |
| `POST /workflows/:id/enable` | Admin | Require a fresh challenge response from the published test executor. A failed return test blocks new starts. |
| `POST /workflows/:id/start` | Agent | `execution` (numeric string), `workflow` (source workflow ID) and `data` with selected scalar columns only. Return `caseId`, `outcome` and the external run ID for a start. Only `start` advances the example. |
| `POST /workflows/:id/report` | Agent | `runId`, increasing `sequence` from 2 and `event` from `progress`, `waiting`, `succeeded`, `failed` or `cancelled`. A guided success requires a confirmed write. |
| `POST /workflows/:id/propose` | Agent | `runId` only. Use the claimed input to evaluate `workflow.write` and return `actionId` and `status`. The ordinary proposal and amendment routes refuse this reserved type. |
| `POST /actions/:id/test-receipt` | Agent | Executor records one test ledger entry during the unexpired execution. Replays return `recorded: false`. |
| `POST /workflows/:id/disconnect` or `/reconnect` | Admin | Drain open runs and pending decisions before disconnecting. A reconnect retains case keys and requires fresh checks. |

The reserved `workflow.` claim prefix is available only through guided setup. Each corrected revision goes through
policy. A confirmed real test ledger receipt counts as completion of that write only. Approval, a summary or an HTTP
success code cannot substitute for a receipt. A denied or timed-out decision cannot be resumed as an approval.

### Select a ticket before claiming

When several tickets qualify at the source, send the ordered references to `POST /api/external-claims/select` with the registered reporter credential. Use the same tenant, agent and step for the subsequent claim.

```json
{
  "step": "implementation",
  "candidates": [
    { "externalRef": "ticket:41", "requestRevision": 2 },
    { "externalRef": "ticket:42", "requestRevision": 1 }
  ]
}
```

Provide 1–300 distinct references, each 1–300 characters without surrounding spaces. A result of `{ "reporterId": "ticket-worker", "selected": 1 }` selects the second item. A null index ends this poll. Validate the reporter, status and index before proceeding. Send no ticket content or credentials in the body.

The [selector](decisions/0060-poll-selection.md) checks the reporter's project, holds, previous grants and evidence for a new revision. Unknown tickets can be selected. No case is opened, no attempt is recorded and no work is reserved. The result can become stale immediately. Open the selected case, claim the step and proceed only on a fresh `start`. If selection fails, stop and check the installation before polling again.

### External step claims

`POST /api/cases/:id/external-claims` starts a participating workflow attempt or records a skip. Use a registered agent token. The credential selects the tenant and reporter. A claim starts no managed job and confers no approval. Ordinary [external run reports](#external-run-reports) never claim a step.

| Field | Contract |
|---|---|
| `step` | Required stable step name, such as `implementation`. Start with a lowercase ASCII letter. Use up to 64 lowercase letters, digits, dots, underscores or hyphens. |
| `requestRevision` | Required positive integer up to 2147483647. Use the same value across polls and execution attempts. Increase it only for an intentional reopen or new request. |
| `executionId`, `attempt` | Required. Same limits and ownership as an external run report. Use a new execution ID for a fresh poll. |
| `workflowId` | Optional. Same format as the report's `details.workflowId`. Repeat it in subsequent reports. |
| `source` | Optional observation at selection time. Send this on the claim only. It never changes ownership, authorization or policy. |

Example observation for a polling workflow

```json
{
  "scheduler": "n8n",
  "trigger": "schedule",
  "intervalMinutes": 5,
  "worker": "Ticket bridge",
  "queue": "Candidates",
  "requiredLabel": "ready",
  "excludedLabels": ["in-progress", "review", "error"]
}
```

Use `schedule`, `manual` or `unknown` for the observed trigger. Use the configured polling interval in minutes from 1 to 10080. Omit `requiredLabel` if the queue does not require a label. Provide up to ten distinct excluded labels. Names and labels start with a letter or digit and permit letters, digits, spaces, dots, underscores and hyphens up to 64 characters. Keep identities, ticket text, private links and secrets out of observations.

Returns `200` with one of four outcomes. See the [request example](pipeline.md#claim-a-step-before-starting-work).

| Response | Meaning |
|---|---|
| `{ "outcome": "start", "externalRunId": "<uuid>" }` | This attempt won the claim. Trimtab recorded sequence 1 as running with no confirmed agent. Continue at sequence 2. Use the UUID to link checks and proposals. |
| `{ "outcome": "already_running" }` | This revision already has a running or waiting attempt. A missing update never releases it. |
| `{ "outcome": "already_completed" }` | The PR opened by this revision's attempt has a confirmed merge. Delivery can still be pending or failed. |
| `{ "outcome": "needs_reconciliation" }` | A hold prevents a new start, the earlier outcome lacks proof, work is outstanding on a prior revision or the requested revision is stale and unknown. Inspect the source and case before proceeding. |

Only `start` allows a worker call. The other outcomes record a standalone `skipped` snapshot with the outcome as `skipReason`. The case returns `claim` with `step`, `requestRevision` and the initial `outcome` on the attempt. Its first `external_run.reported` audit entry contains the same fields. Replaying a skip returns its original outcome. Replaying a grant returns the current non-start outcome. Neither replay refreshes the attempt.

**Completion evidence.** The tracked PR must belong to a real executed publication attached to the winning attempt. Trimtab accepts the watcher's merged state or an executed real merge for the same case, repository and PR number with a 40- or 64-digit hexadecimal commit (`pr.merge` result `sha` or `github.pr.merge` result `mergeCommit`). A later review execution may merge that same PR. A summary, reported success, another PR, queued decision or simulated result cannot establish completion.

Only the original reporter can advance the revision. A higher revision can start after a confirmed merge or after a failed or cancelled attempt with no actions beyond rejected or compensated ones. A later execution of the same revision cannot take over. A new request still goes through action policy. See [ADR 0045](decisions/0045-external-step-claims.md).

### Hold new starts

Read the step and version from [work history](#work-history). A project approver can send `POST /api/cases/:id/step-control` with the following fields.

```json
{ "step": "implementation", "version": 0, "held": true, "reason": "Investigating a failed build" }
```

The reason must be nonblank and at most 500 characters. The first version is zero. A successful response contains the step, new state, reason and incremented version. Resume with `held: false`, the current version and a new reason. A stale version, duplicate command or step without a prior grant returns `409`. Reload before deciding again. A timeout leaves the outcome unknown until verified.

Migration 048 stores holds by case and step. They persist across restarts and request revisions. The hold and its `external_step.held` or `external_step.resumed` audit entry commit together. An otherwise eligible poll while held records stage `Held by operator` and returns `needs_reconciliation`. A fresh execution after resumption must still pass all claim checks. Current grants, pending decisions, other steps, the managed pipeline and the source ticket keep their own state. A reporting-only client cannot be held this way.

Malformed input, identity overrides and sensitive identifiers return `400`. Missing or human credentials return `401`. A managed run token, paused agent or attempted ownership change returns `403`. A case outside the tenant returns `404`. A conflicting or superseded attempt, reused execution on another case or new start during a global halt returns `409`.

## Agent runs

For an isolated review, open the case and choose **Runs & Pipeline → Pull request revision**. The selector shows the PR number and abbreviated commit. The console sends the full SHA in `headSha` alongside `pr`. A stale selection fails before a job starts. Run history links to the original commit.

**Mandatory isolation.** On installations with `TRIMTAB_REQUIRE_ISOLATION=on` the [isolated job settings](pilot-runbook.md#isolated-jobs) override per-role sandbox choices and host credentials. In `POST /api/cases/:id/runs` an approver can include an integer `pr` for a workspace role. Select an open PR belonging to this case and repository. With one open PR the server selects it automatically. With several, supply the number. With none and no selection the checkout starts on the current default branch. The response includes `isolated: true` and, for a selected PR, `workspace.pull` with `pr`, `base` and `headSha`. Pipeline jobs use their triggering PR revision. Stale or incomplete revisions require a fresh request.

The job can propose `pr.review` only for that PR and SHA. A writer can continue a PR on the assigned case branch and propose `git.push` for the full SHA-1 at `HEAD`. Keep the new history linear, at most 100 commits, with a Git bundle of at most 16 MiB. Draft `pr.open` requests must target the repository default branch from the assigned branch. To change one of these proposals, reject it and submit a fresh one. See [ADR 0055](decisions/0055-isolated-runs.md).

Trimtab can start agents itself ([ADR 0010](decisions/0010-agent-runner-and-run-tokens.md)). `TRIMTAB_RUNNER` names the runtimes the server has: `claude-code` (Anthropic's Claude Code), `codex` (OpenAI's Codex CLI, for ChatGPT's models) and `gemini` (Google's Gemini CLI), each installed and logged in, or with its API key set, for the account that runs the server. An approver picks a role and a task on a case page under **Agent runs**. Each role is a file in [`agents/roles`](../agents/roles): a description, the tools it may use (in Claude Code's names), and its instructions. Trimtab starts the role's runtime headless with a token valid only for that run and that case, passed in the environment, never on the command line; the agent's process doesn't inherit the server's secrets. Everything the agent does outside goes through the MCP tools and the policy, as with any agent. Roles that write code (`implementer`, `reviewer`) work in a git worktree on the case's branch `agent/tt-<n>` and need GitHub configured. Runs are queued, limited in number (`TRIMTAB_RUN_CONCURRENCY`), time (`TRIMTAB_RUN_TIMEOUT_MINUTES`) and cost (`TRIMTAB_RUN_MAX_USD`), can be stopped from the case page, and are recorded with their runtime, model, result, turns, tokens and cost.

**Who works on what** ([ADR 0028](decisions/0028-runtimes-and-models-per-role.md)). Each role is a task of the pipeline, and an admin decides on the **Agents** page which runtime and model take it on: say Claude for implementing, a ChatGPT model through Codex for planning, and Gemini for a second opinion in review. Models are offered from each runtime's common ones (aliases such as `opus` or `pro` follow the maker's latest model), and any other name the runtime takes can be typed. A role file may set its own `runtime` and `model`; the page overrides it, every change is in the audit log, and runs already waiting keep what they were started with. Each runtime authenticates with its API key, entered on the **Setup** page, or with the server account's login where the program has one (Claude Code, `codex login`), or a cloud; only runtimes that can authenticate are offered ([ADR 0032](decisions/0032-one-way-to-give-runtimes-their-keys.md)). Each runtime is held to what it can enforce: Claude Code to the role's tool list, Codex to its sandbox (the worktree writable for roles that write code, read-only otherwise, no network), Gemini CLI to the role's tools mapped to its own.

**Cost estimates.** The **Agents** page shows published standard API prices for supported Codex models, including GPT-6.3 Astra. Both individual and bulk assignments use these automatically. Existing assignments with `pricing: null` and role defaults also pick them up. Select **Use custom prices** to override both rates, or clear the checkbox to return to automatic pricing. A manual input price applies equally to fresh and cached tokens. When a runtime reports only tokens and no prices are available for the selected model, a policy with cost budgets requires both rates before a managed run can start.

Trimtab counts cached input once at its published rate when available. Run history and budget totals use the runtime's reported cost if present. Otherwise the `agent.run_finished` audit entry includes the prices and cached token count used for the estimate. The estimate can differ from billing, for example on a subscription, a long request or a different service tier. A Codex run can exceed the remaining allowance before the next budget check. See [ADR 0028](decisions/0028-runtimes-and-models-per-role.md).

**Retrying work.** Inspect the last result and pending actions first. **Start run** creates a fresh session for the selected role on the same case. Include the unfinished task and what the role should check before repeating work. For a failed external workflow, use that workflow's retry mechanism. **Restart case** skips pending triggers and can reject queued actions.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-assignments-dark.png">
  <img alt="Agents with managed roles, assigned runtimes and models, an external client and missing permission links." src="images/agent-assignments-light.png">
</picture>

## Pipelines

With the runner on, Trimtab also decides who acts next ([ADR 0012](decisions/0012-pipelines-as-event-rules.md)). [`pipelines/customer-request.yaml`](../pipelines/customer-request.yaml) is a list of rules: when something happens on a case (a mail arrives, an action is carried out or rejected, a pull request is reviewed or merged), start a run of a given agent with a given task. The engine reads these events from the audit log, so a restart misses nothing. A case runs one agent at a time; later triggers wait, and a case stops after `maxRunsPerCase` runs so a person can take over. The case page shows the stage and every rule that fired, with what came of it; approvers can pause and resume a case's pipeline there. The pipeline says who acts; the policy still says what they may do, and mails to customers and merges still wait for a person. Validate the file with `npm run trimtab -- pipeline check`.

## Decision readiness

<picture>
  <source media="(max-width: 600px) and (prefers-color-scheme: dark)" srcset="images/decision-states-phone-dark.png">
  <source media="(max-width: 600px)" srcset="images/decision-states-phone-light.png">
  <source media="(prefers-color-scheme: dark)" srcset="images/decision-states-dark.png">
  <img alt="Three open cases. A reviewer is running, a revision is pending and only one case needs a decision." src="images/decision-states-light.png">
</picture>

After applying migration 052, use `GET /api/actions?status=queued&readyOnly=true` to list decisions that have cleared workflow checks. The limit applies after evaluating holds. The console narrows those decisions to the current approver. Auditors can follow ready decisions in read-only mode. Case counts represent work ready for the team. The unfiltered queued list and case actions retain held proposals with `decisionHold.kind` and `decisionHold.reason`.

**Edit first** and its keyboard shortcut are unavailable for merges, verified ticket closures, guided writes, worker commands and staging changes. Request a new proposal when a source revision, reviewed commit or intended destination changes.

| What the case shows | What happens next |
| --- | --- |
| Awaiting review | The current PR commit or plan revision needs an automated verdict. A finished run alone cannot release the decision. |
| Changes requested | Review the feedback in the case. A different commit must clear the applicable checks. |
| On hold | Check the reason. A stale target or an expired approval requires a new proposal. Reject an obsolete worker command on its case before requesting a replacement. |
| Waiting for another approver | An eligible second person can review the same revision. |

Use **Request changes** with instructions to return the exact merge. On an existing `github.pr.merge`, the workflow receives the rejected action with the instructions in `decision.comment`. A blank rejection ends that decision without revision instructions. On a native PR, Trimtab records the review and the configured pipeline can start rework. **Approve this commit** records review feedback; when only an automated reviewer requested changes on the current commit (and no human requested changes), an approver can approve that commit to override the automated findings and unlock merge queueing. Only **Authorize merge** approves the merge action.

If GitHub accepts only a conversation comment, Trimtab retains the requested verdict for new change requests. For an older **Comment only** entry, open **Leave pull request feedback**, select **Use earlier feedback**, check the text against the current commit and choose **Request changes**. This sends a new request. No historical comment is reinterpreted automatically. See [ADR 0066](decisions/0066-decision-readiness.md).

## Execution

Use `TRIMTAB_REQUIRED_REAL_ACTIONS` to require real connectors for a comma-separated list of exact types. Missing connectors hold approved work, including the corresponding undo types. See `GET /api/execution/holds` and the catalog. Audit completion mode is `real`, `internal` or `simulated`. Internal plan actions still advance the pipeline. An all-simulation demo can advance on simulated results. A mixed installation or one with strict requirements ignores simulated external completions.

A `pr.review` payload must carry `commit`. A `pr.merge` target requires `repo`, `pr`, `base` and `headSha`. Replace old unpinned actions after reviewing the current revision. For example, `TRIMTAB_PROTECTED_MERGES='{"example/app":{"checks":{"test":42},"reviewers":["independent-reviewer"]}}'` requires the named GitHub App check and independent formal approval on the exact commit. Use actual trusted IDs and branch protection. [ADR 0040](decisions/0040-reviewed-merge-targets.md) describes the checks and race boundaries.

See the [pilot runbook](pilot-runbook.md) for identity gateway sign-in, isolation and key rotation. [Release evidence](#release-evidence) covers separate deployment projects.

The [connector catalog](../packages/connectors/src/action-types.ts) checks the action type, target and payload before evaluation. An invalid proposal returns 400 with the validation problems. After the policy decision and any required approval, the server records `approved → executing → executed` or `failed` in the audit log. A configured connector carries out the action. An unavailable required connector holds the proposal. Simulations record the effect in **Outbox**.

Mail uses SMTP for `mail.send` and an IMAP folder for `mail.draft`. See `TRIMTAB_SMTP_*` and `TRIMTAB_MAIL_FROM` in [.env.example](../.env.example). Sent mail carries the case reference `[TT-<n>]` in its subject, follows the conversation with `In-Reply-To` and `References` and is filed in the case. Recovery looks for the filed Message-ID. Missing proof requires a [provider check](#connector-recovery). A second real write with the same case, type, target and payload fails before dispatch while the first is executing or awaiting reconciliation.

Set `TRIMTAB_GITHUB_TOKEN` and `TRIMTAB_GITHUB_REPOS` to enable GitHub.
On GitHub, agents never hold credentials ([ADR 0013](decisions/0013-github-connector-and-pull-request-tracking.md)). They commit in Trimtab's working copy of the repository (`<TRIMTAB_WORKSPACE_DIR>/<owner>/<name>`, a clone you create once) and propose `git.push` with the branch and the exact commit; Trimtab pushes that commit, never forced, with its own token. Pull requests are opened as drafts unless `draft: false`. Trimtab then watches every pull request a case opened: comments, reviews and the merge appear on the case page, and agents read them with `case_pull_requests`.

## Stopping things

Three kill switches stop everything in their scope at once ([ADR 0014](decisions/0014-kill-switches.md)), each with a reason that goes into the audit log:

- Approvers can **pause an agent** on **Agents**. Trimtab refuses its tokens, stops its managed runs and holds its approved actions until it is resumed. An external worker can keep running after its reports stop.
- Approvers can **pause the pipeline** in the top bar or on a single case. New pipeline runs stop and rules that fire meanwhile are recorded as skipped. Existing runs continue.
- Admins can **halt everything** in Trimtab from the top bar. Managed runs stop and approved actions wait. Agents can still propose work. Actions the policy would allow wait in the inbox.

For one ticket, use **Pause new starts** to prevent further grants for the selected step. **Request stop** asks a [participating worker](#worker-commands) to stop its current attempt at a safe checkpoint. Check for confirmation. Use the source system to stop an external schedule or a worker without a stop channel. Authorized writes can still proceed.

**Stop run** affects a single managed run. **Restart case** cancels managed runs, skips pending triggers and resumes the case pipeline. Review the listed decisions and any open executions before restarting.

A banner on every page shows what is stopped, by whom and why. Resuming replays nothing: the inbox shows what waits. The CLI flips the same switches when the console is unreachable.

## Undoing

Connectors declare what they can undo ([ADR 0017](decisions/0017-compensations-and-rollback.md), [ADR 0027](decisions/0027-undo-every-step-and-link-its-commits.md)). [Worker commands](#worker-commands) have no undo. A rollback cannot restart a stopped attempt or recreate a released source lock. Resuming a held step allows future eligible requests.

Some steps are put back as they were: a push goes back to the previous commit (or the branch is deleted), a pull request is closed, a comment or a draft deleted, a policy change undone by activating the version before it again, a simulated effect undone in the outbox. Others can only be answered, because people may have seen them: a merge gets a commit on its base branch that reverts it, and a sent mail a retraction to the same recipient in the same thread, with text the person writes. Answering is no way back, so a sent mail or a merge is never T1: an action the policy rates T1 that Trimtab can't put back counts as T2, and the shipped policy rates the answers like what they answer. A read has nothing to undo. On a case's page under **Undoing**, an approver undoes one action, rolls the case back to before one step (that step and everything after it, newest first), or rolls back the whole case; rolling back pauses the case's pipeline first and names what can't be undone. Undoing is itself an action (`<type>.undo`), proposed by Trimtab's own agent `trimtab` for the person who asked, rated by the policy and carried out by the executor, also while the original agent is paused. Undoing fails, with the reason, where the world moved on since: a branch someone pushed to, a revert that conflicts with a later change, a policy that was changed again.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/case-undo-dark.png">
  <img alt="Rollback preview in execution order with three restores and a compensating email. The original email stays delivered." src="images/case-undo-light.png">
</picture>

## Incidents and postmortems

When something went wrong, an approver opens an **incident** (Incidents page): what is wrong, which agent, optionally pausing it at once. Notes record what was found; resolving it says what was done and can resume what the incident paused. Notes and resolutions stay out of the audit log, which keeps their hashes. Circuit breakers (see [Policy](#policy)) open incidents on their own.

Once an incident is resolved, an approver writes its **postmortem** on the incident page. It has a summary, the impact, a timeline, the cause, what helped, what didn't, and follow-ups. Trimtab drafts it from the incident: the timeline from the audit log of its cases, actions and runs, the cause from its notes, the first follow-up from the resolution. Saving it makes the incident `reviewed`. The postmortem downloads as Markdown. A follow-up can be a policy change: admins propose it on the incident page with the same editor as on the Policy page, it is linked to the incident, and another person approves it.

## People and roles

| Role | May |
|---|---|
| `auditor` | read everything: inbox, cases, agents, audit log, policy |
| `approver` | also approve and reject queued actions, and open cases |
| `admin` | also manage users and agents |

On a fresh installation the console asks for the setup code the server wrote to `data/setup-code.txt` and creates the first admin with it ([ADR 0030](decisions/0030-first-admin-in-the-console.md)); after that, admins create accounts under **Users**. Passwords are stored as salted scrypt hashes and need at least 12 characters. A login lasts 12 hours (`TRIMTAB_SESSION_HOURS`) in an `HttpOnly`, `SameSite=Strict` cookie; ten wrong passwords in a row lock the account for 15 minutes. Disabling a user or resetting their password ends their sessions at once. The last active admin can't be demoted or disabled. Logins, failed logins and every account change are in the audit log.

With the [signed MFA gateway](pilot-runbook.md#identity-and-offboarding) enabled, the server requires a mapped provider subject. Use an existing administrator to provision local roles and have the installation operator bind each new subject. The gateway replaces password login and bootstrap. Account creation through the API returns only the account. Disable departing users in Trimtab as well as at the provider. This ends their Trimtab sessions, cancels pending chat challenges and revokes [verified chat links](#chat-ownership).

### Approving by email reply

These settings apply when the installation allows email decisions. Gateway and restricted project installations use console decisions.

With SMTP configured, approvers who entered an email address and turned on notifications (under their name in the sidebar, or by an admin under **Users**) get a mail for every action that waits for a decision. For T2 actions its subject carries a one-time code, `[Trimtab approval XXXX-XXXX]`; replying with **APPROVE** or **REJECT** as the first word decides, and the rest of the reply becomes the comment. Quoted text is ignored. A reply only counts if it comes from the address the code was sent to, the code is unused and less than 72 hours old, and the action is still queued; otherwise nothing is decided and the attempt is audited. The approver gets a short confirmation either way. T3 actions only get a notice: they are decided in the console. The same people get a notice when an action opens a pull request, with its link and whether it is a draft. Inbound mail must be configured too, since replies arrive through the watched mailbox ([ADR 0011](decisions/0011-human-decisions-outside-the-console.md)).

The server listens on `127.0.0.1` by default. Before making it reachable from other machines, put it behind HTTPS and set `TRIMTAB_SECURE_COOKIES=true`.

## Configuration in the console

The **Setup** page shows each connector with its action types, and what else the tenant works with. Admins change it there ([ADR 0031](decisions/0031-configuration-in-the-console.md)): each area's settings (mail, GitHub, agent runs, pipeline), the n8n action types, the pipeline and the roles, and the secrets those files refer to as `${NAME}`. What is set there goes over the environment (default tenant) or `tenants/<id>.yaml`; removing it hands the setting back. Saving checks that the server could start with the result and refuses it otherwise. Passwords, tokens and API keys are stored encrypted under `TRIMTAB_SECRET_KEY`, or the key file the server creates without it, and never shown again. Every change is in the audit log, secrets without their value. Changes apply when the server restarts: the page says when some are waiting, and admins press **Restart now** there, which also reads `.env` again ([ADR 0033](decisions/0033-one-process-that-restarts-itself.md)). It restarts the whole installation for a few seconds; running agents are recorded as interrupted.

## Tenants

One installation can serve several organizations or teams ([ADR 0021](decisions/0021-tenants-as-schemas.md), [ADR 0022](decisions/0022-people-and-agents-per-tenant.md)). Each tenant has its own agents, people, policy and audit log, in a database schema of its own; a single-tenant installation is just the default tenant.

```powershell
npm run trimtab -- tenant add acme --name "Acme Corp"
npm run trimtab -- --tenant acme user add anna --name "Anna" --role admin
```

`tenant add` creates the tenant and activates the policy file as its first policy. People log in with the tenant's id; each tenant has its own accounts. The console switches between the tenants a browser is logged in to. An agent's token names its tenant, so agents need nothing else. Each tenant's audit log has its own chain and anchors (`audit-anchors.acme.jsonl` beside the default file). A tenant runs for real once it has a configuration of its own ([ADR 0023](decisions/0023-configuration-per-tenant.md)): `tenants/<id>.yaml`, with the names of the environment settings for its policy file, mailbox, GitHub, runner and pipeline (see [`tenants/example.yaml.example`](../tenants/example.yaml.example)). Secrets are written as `${VARIABLE}` and set in the server's environment. A tenant takes nothing tenant-specific from the environment, so it never works with the default tenant's credentials. Without a file, a tenant simulates every action and starts no agents. Changes to a file take effect when the server restarts.

**An existing n8n pipeline** comes under governance through the n8n connector ([ADR 0024](decisions/0024-n8n-connector.md)). The tenant declares its own action types in a file that `TRIMTAB_N8N_FILE` names (see [`tenants/example.n8n.yaml.example`](../tenants/example.n8n.yaml.example)): a schema for target and payload, the webhook that carries the action out, and optionally one that undoes it. The pipeline proposes over REST with its agent token instead of acting itself. Once an action is approved, Trimtab posts it to its webhook, signed with a shared secret (`x-trimtab-signature: sha256=<hmac>`) and with the action's id as idempotency key, and the workflow does the work with its own credentials. The call names who decided and their comment (`decision: { by, comment }`), so an approver's answers to the agent's open questions can travel with the action, e.g. onto the ticket. A workflow that opened a pull request names it in its answer (`pullRequest: { repo, number, url, head, base, draft }`): the case then tracks it like one Trimtab opened itself, linked to the action, and approvers who get notifications hear that it is there. To keep everything about one ticket in one case, the workflow opens its case with the ticket as `externalRef`; a second workflow for the same ticket gets the same case back. To wait without polling, the workflow sends its Wait node's resume URL as `callbackUrl`. Trimtab calls it once the action is refused, rejected, carried out or has failed. Only URLs on the tenant's own n8n are accepted. The guide [docs/pipeline.md](pipeline.md) walks through attaching a pipeline.

## Reports

The **Reports** page makes a tenant's evidence for a period ([ADR 0025](decisions/0025-evidence-reports.md)): its agents and what they may do, and its policy versions with who proposed and approved them. It also shows how decisions went per tier and type (on their own, refused, waited, approved unchanged, amended, rejected, time to a decision), the incidents with their postmortems, and whether the audit log is intact. It is computed from the audit log, and every figure names the audit entries it counts. Read it in the console, or download it as a printable HTML page or a PDF. Making a report is recorded in the audit log with the report's SHA-256, which the report shows too.

## API

All routes are under `/api`. Agents authenticate with `Authorization: Bearer <token>`; people with the session cookie, plus the header `X-Trimtab-Request: 1` on every state-changing request (CSRF protection; the console sends it).

| Method | Path | Who | Purpose |
|---|---|---|---|
| `GET` | `/health` | anyone | Liveness check |
| `GET` | `/ready` | auditor | Tenant readiness, issues and queue metrics. HTTP 503 flags a hold. |
| `GET` | `/audit/status` | auditor | Shared chain status, verified coverage, timestamps and latest anchor. Request `/audit/verify` to force a full check. |
| `GET` | `/cases/:id/delivery` | auditor | Confirmed merge, separate delivery setting and release milestones |
| `POST` | `/cases/:id/delivery` | pinned CI agent | Record an ordered release event |
| `GET` | `/cases/:id/verifications?summary=true` | auditor | Exclude screenshots and check output. Use `?artifact=<uuid>` to load one full record. |
| `POST` | `/auth/login` · `/auth/logout` | anyone · logged in | Sign in with `userId` and `password` or use `gateway: true` with a fresh signed MFA assertion. Include `tenant` for a named tenant. Browsers then send `x-trimtab-tenant`. Logout ends the current session. |
| `GET` · `POST` | `/auth/first-admin` (`setupCode`, `id`, `displayName`, `password`) | anyone | Whether the installation still needs its first admin; create it with the setup code and log in ([ADR 0030](decisions/0030-first-admin-in-the-console.md)) |
| `GET` | `/auth/session` | logged in | The current user and tenant, plus `gateway: true` when the installation requires the identity gateway |
| `GET` | `/auth/tenants` | anyone | The tenants this browser is logged in to |
| `POST` | `/auth/password` | logged in | Change one's own password (`currentPassword`, `newPassword`) when local sign-in is enabled |
| `POST` | `/auth/contact` | logged in | Set one's own `email` (or `null`) and `notifyByEmail` |
| `GET` | `/context-packs` (`?all=true` for full history) | auditor | Active shared project context packs (or full version history) |
| `POST` · `DELETE` | `/context-packs` · `/context-packs/:name` | admin | Publish a new immutable context pack version (tenant-wide or repo-scoped) or archive an active pack, audited with SHA-256 digest |
| `GET` | `/cockpit` | auditor | Decisions, managed runs, recent external outcomes, 24h spend and budget, paused agents and 30-day delivery metrics |
| `GET` | `/cases` | auditor | [Case activity](#case-activity), action counts and release status |
| `POST` | `/cases/:id/ticket/check` | approver | Refresh the [linked ticket observation](#answered-feature-requests) |
| `POST` | `/cases/:id/ticket/close` | approver | Review a previous answer and propose closure with `replyId` and the observed `version` |
| `POST` | `/cases/:id/reopen` | approver | Start a new revision with the current resolution's `actionId` |
| `GET` | `/cases/:id/history` | auditor | [Work history](#work-history) and current step controls |
| `POST` | `/cases/:id/step-control` | approver | [Hold or resume new starts](#hold-new-starts) on one case and step |
| `GET` | `/cases/:id` · `/cases/:id/actions` · `/cases/:id/artifacts` · `/cases/:id/verifications` | auditor | Case details, actions, structured Git/ticket artifacts, and verification evidence (checks, diff stats, preview URLs, screenshots) |
| `POST` | `/cases/:id/verifications` | agent or approver | Record a structured verification artifact on a case (run-scoped for agents; also exposed via MCP `report_verification`), audited as `verification.recorded` |
| `PATCH` | `/cases/:id` | approver | Attach or update a case's external ticket `url` and `externalRef` (e.g. ClickUp or GitHub issue), audited as `case.updated` |
| `GET` | `/cases/:id/messages` · `/cases/:id/pull-requests` | auditor | A case's conversation; its pull requests with comments, reviews and merge |
| `POST` | `/cases/:id/notes` | approver | Record a human steering note on the case (`text`, optional `startRole` and `repo` to start a run immediately) |
| `POST` | `/cases/:id/restart` | admin | Cancel active managed runs, unpause the case pipeline, optionally reject queued actions and start a fresh run (`agentId`, `task`, `repo`, `clearQueued`). External workflows keep running. |
| `DELETE` | `/cases/:id` | admin | Delete a case and its operational rows while preserving the append-only audit log (`case.deleted`); refuses cases that activated a policy version |
| `GET` · `POST` | `/pull-requests/:id/inspect` · `/review` | auditor · approver | Inspect files, commits and checks. Use `?patches=false` for a summary. Post `verdict` (`comment`, `approve` or `changes_requested`), `body` and the displayed `headSha` for formal reviews. Check the returned `kind` for a comment fallback. |
| `POST` | `/pull-requests/:id/merge-proposal` | approver | Queue a governed `pr.merge` action for the open pull request's current `headSha` once review and merge gates are clear (optional `method`: `merge`, `squash` or `rebase`). Always waits for explicit human approval. |
| `GET` · `POST` | `/cases/:id/runs` | auditor · approver | A case's agent runs; start one (`agentId`, `task`, optional `repo`) |
| `GET` | `/external-runs/capabilities` | registered agent | Check the reporting version and authenticated reporter before opening a case. |
| `GET` · `POST` | `/cases/:id/external-runs` | auditor · registered agent | Read observed attempts or [report a snapshot](#external-run-reports). Reports start no jobs and supply no decision or verification evidence. |
| `POST` | `/cases/:id/external-claims` | registered agent | [Claim a step](#external-step-claims) before invoking an external worker. Only `start` grants a new attempt. |
| `POST` | `/cases/:id/external-runs/:runId/commands` | approver | [Propose a stop or conditional source lock repair](#worker-commands) for this attempt. |
| `GET` | `/cases/:id/external-runs/:runId/command` | original reporter | Collect the outstanding command on this attempt. |
| `POST` | `/cases/:id/external-runs/:runId/receipt` or `/source` | original reporter | Submit a command receipt or a versioned label observation. |
| `POST` | `/external-claims/select` | registered agent | [Select a ticket](#select-a-ticket-before-claiming) in the reporter's project without opening a case or making a claim. |
| `GET` | `/runs/:id` · `/runs/:id/output` · `/runs/:id/stream` · `/runner` · `/runner/models` | auditor | One run, its buffered live output or SSE stream, runner runtime/role status, and live discovered models per provider (`?refresh=true` bypasses cache) |
| `GET` | `/setup` | auditor | Each connector with what it reaches and its action types, and each area of the configuration with its state ([ADR 0029](decisions/0029-setup-page-and-models-to-choose-from.md)) |
| `POST` | `/connectors/:id/check` | admin | Test a connector's connection without carrying anything out |
| `GET` · `PUT` | `/settings` (`changes`: `[{ key, value }]`, `null` to remove) | admin | Configuration set in the console, without secrets' values; changes are checked and apply on restart ([ADR 0031](decisions/0031-configuration-in-the-console.md)) |
| `POST` | `/server/restart` | admin | Restart the server to apply changes; 202, then the server goes down for a few seconds; 409 if it was not started by `npm start` or a service ([ADR 0033](decisions/0033-one-process-that-restarts-itself.md)) |
| `PUT` | `/agents/assignment` (`runtime`, `model`, `pricing`, optional `scope`: `managed` \| `all`) | admin | Assign one baseline runtime and model to all managed roles or all non-system agents at once |
| `PUT` | `/agents/:id/assignment` (`runtime`, `model`, `pricing`) | admin | Which runtime and model the agent works with |
| `POST` | `/runs/:id/cancel` | approver | Stop a queued or running run |
| `GET` | `/pipeline` · `/cases/:id/pipeline` | auditor | The pipeline; a case's stage, pause state and fired rules |
| `GET` | `/pipeline/catalog` | auditor | Supported event names and the field types accepted in conditions |
| `POST` | `/pipeline/preview` | auditor | Test `name`, `attributes` and an optional `repo` against the loaded pipeline. Returns ordered matches, role availability and active guideline versions without starting work |
| `POST` | `/cases/:id/pipeline/pause` · `/resume` | approver | Stop or restart the pipeline for one case |
| `POST` | `/cases` | agent or approver | Open a case with `title` and optional `source`, `externalRef`, `url`, `description` and [project repository](#project-access). A description becomes the opening brief. An existing reference in the same scope returns the original case with 200 ([ADR 0026](decisions/0026-cases-for-things-in-other-systems.md)). |
| `POST` | `/actions` | agent | Propose as the authenticated agent with `caseId`, `type`, `target`, `payload`, `reason` and optional `compensation`, `callbackUrl` or `externalRunId`. With a bound attempt, an optional [proposal key](workers.md#propose-one-write) returns the same action ID and current status on retry. |
| `GET` | `/actions?status=&caseId=` · `/actions/:id` · `/actions/:id/review-gate` | auditor | Actions, oldest first; `plan.review` targets require `planActionId` and `planRevision` ([ADR 0039](decisions/0039-action-revisions.md)). Automated plan-review status & findings for `plan.propose` ([ADR 0037](decisions/0037-structured-plans-and-plan-review.md)) |
| `GET` | `/actions/:id/outcome` | original external proposer | [Recover a callback](#workflow-recovery) with the action ID, without requesting another execution |
| `POST` | `/cases/:id/external-runs/:runId/confirm-stopped` | admin | [Confirm a stop without an effect](#workflow-recovery) using the reviewed report sequence and evidence |
| `POST` | `/actions/:id/approve` · `/actions/:id/reject` | approver | Supply the displayed `revision` and optional `comment`. Missing or stale revisions return 409. Refresh and review before retrying. |
| `POST` | `/actions/:id/reconcile` | admin with project access | [Record provider evidence](#connector-recovery) for the exact failed attempt |
| `POST` | `/actions/:id/amend` | approver | Change a queued action's `target` and/or `payload` before deciding (optional `comment`); re-checked by catalog and policy, both versions audited |
| `GET` | `/audit?afterSeq=&limit=&caseId=` · `/audit/verify` | auditor | Read the audit log page by page; verify the hash chain and its anchors |
| `POST` | `/audit/anchor` | admin | Anchor the newest entry now |
| `GET` | `/agents` · `/agents/:id` | auditor | Agents and their status (never their tokens) |
| `POST` | `/agents` (`id`, `description`, `worksWith`) · `/agents/:id/rotate` | admin | Register agents and issue tokens; new tokens are returned once |
| `POST` | `/agents/:id/pause` (`reason`) · `/agents/:id/resume` | approver | Kill switch for one agent: tokens refused, runs stopped, approved actions held |
| `GET` | `/switches` | auditor | Which global kill switches are engaged, by whom and why |
| `GET` · `POST` | `/cases/:id/rollback` (`reason`, optional `from`, `payload`) | auditor · approver | A case's executed actions, and whether and how each can be undone; roll the case back, or back to before the action `from` |
| `POST` | `/actions/:id/undo` (`reason`, optional `payload`, e.g. a retraction's `body`) | approver | Undo one executed action |
| `GET` | `/incidents?unresolved=` · `/incidents/:id` | auditor | Incidents, newest first; one with what it is about and its notes |
| `POST` | `/incidents` · `/incidents/:id/notes` · `/contain` · `/resolve` | approver | Open (`title`, optional `summary`, `agentId`, `pauseAgent`, `caseIds`, `actionIds`, `runIds`), note (`text`), contain, resolve (`resolution`, `release`; lifting a halt needs an admin) |
| `GET` | `/incidents/:id/postmortem/draft` | approver | A postmortem drafted from the incident and the audit log |
| `POST` | `/incidents/:id/postmortem` | approver | Write the postmortem of a resolved incident (`summary`, `impact`, `timeline`, `cause`, `helped`, `hurt`, `followUps`); it becomes `reviewed` |
| `GET` | `/incidents/:id/postmortem.md` | auditor | The postmortem as Markdown |
| `POST` | `/incidents/:id/policy-changes` | admin | Propose a policy change as a follow-up of the incident (`source`, `summary`) |
| `POST` | `/switches/halt` (`reason`) · `/switches/halt/release` | admin | Halt everything; lift the halt |
| `POST` | `/switches/pipeline` (`reason`) · `/switches/pipeline/release` | approver | Pause and resume the pipeline |
| `GET` · `POST` | `/users` | admin | List users or create one (`id`, `displayName`, `role`). Local sign-in returns an initial password once. The MFA gateway requires a separate identity binding and returns no password. |
| `PATCH` | `/users/:id` | admin | Change `role` or `status` |
| `POST` | `/users/:id/reset-password` | admin | New random password, returned once. The gateway disables local resets and changes. |
| `POST` | `/users/:id/contact` | admin | Set a user's `email` and `notifyByEmail` |
| `GET` | `/catalog` | auditor | The action types that can be executed, with their target and payload schemas |
| `GET` | `/outbox` | auditor | What the simulated connector has done, newest first |
| `GET` | `/reports?from=&to=&format=` | auditor | The evidence report for a period (UTC dates, both included) as `json`, `html` or `pdf`; recorded as `report.generated` with its hash |
| `GET` | `/agents/:id/track-record` | auditor | How people decided the agent's actions, per type, and where the trust ramp stands |
| `GET` | `/policy` | auditor | The active policy |
| `GET` | `/policy/versions` | auditor | Every version of the policy, the active one first, with who activated it and why |
| `GET` | `/policy/versions/:seq` | auditor | One version with its YAML source |
| `POST` | `/policy/changes` | admin | Propose a new version (`source`, `summary`, optional `caseId`); it waits as a T3 action for someone else's approval |

Agents also have the MCP endpoint `POST /mcp` (outside `/api`), authenticated with their token; see [Agents](#agents).

In project-restricted tenants, tenant-wide reports and postmortem exports require a named tenant administrator. Report JSON, HTML, PDF and postmortem Markdown responses set `Cache-Control: no-store`. The `X-Report-SHA256` header covers the filtered report object across formats.

## Audit log

New entries use the following payload fields. Consumers should still accept historical events with embedded content. Retrieve current details from the authorized action or run.

| Event | Content evidence |
| --- | --- |
| `action.proposed` | `contentSha256` for `{target, payload}` and `rationaleSha256` for `{reason, compensation}` |
| `action.amended` | `beforeSha256` and `afterSha256` for each `{target, payload}`, plus the resulting revision, tier and filtered comment |
| `action.executed` | `resultSha256` for the result object and a separate `mode` |
| `action.failed` | `errorSha256` for `{error}` |
| `agent.run_requested` and `agent.run_finished` | `taskSha256` at request time, then nullable `resultSha256` and `errorSha256`. The session ID stays on the run. |

Object digests use SHA-256 over canonical JSON. Run text digests use SHA-256 over UTF-8. Both cover the stored, filtered representation. See [ADR 0053](decisions/0053-data-boundary.md).

Each entry contains the SHA-256 hash of its content and the hash of the previous entry. The content is serialized as canonical JSON before hashing. An entry is always written in the same transaction as the change it records. An advisory lock makes concurrent writers form one gapless chain. A database trigger blocks `UPDATE`, `DELETE` and `TRUNCATE`.

The chain detects changed, removed and reordered entries. On its own it can't detect cut-off newest entries or a log that was edited and completely re-hashed. For that the server **anchors** the newest entry's number and hash outside the database: at startup, every 15 minutes and on shutdown, into `data/audit-anchors.jsonl` by default ([ADR 0008](decisions/0008-audit-anchoring.md)). Verification checks the chain and every anchor. Point `TRIMTAB_ANCHOR_FILE` at a different disk or share than the database; the anchors are only as trustworthy as their separation from it.

## Chat ownership

1. Sign in, open **Account → Chat approvals** and choose the provider. Send the one-time command privately to the configured app. The code expires after five minutes. Replacing it, signing out or disabling the account invalidates it. Never paste the command into tickets or public channels.
2. Select **Check for reply**. Check the displayed account ID against your own provider profile before confirming in the session that issued the command. An unexpected reply is a reason to cancel. A signed reply alone grants no authority.
3. Use **Remove link** to stop decisions from that account. An administrator can remove a link under **Users → Contact**. Approvers must repeat verification after migration 047, after offboarding or when changing accounts. A chat ID in a contact update is refused.

The authenticated console uses `GET /api/auth/chat-links` to read availability, verified IDs and its own pending challenges. `POST /api/auth/chat-links/:channel/start` returns `id`, `expiresAt` and the code once. `POST /api/auth/chat-links/:channel/confirm` accepts only the challenge `id`. `DELETE /api/auth/chat-links/:channel` cancels or revokes. Administrators may call `DELETE /api/users/:id/chat-links/:channel`. Channels are `slack` and `teams`.

Set the callback base to `/api/integrations` for the default tenant or `/api/integrations/<tenant>` for a named tenant. Keep bodies and credentials out of request logs. Use the same timestamp and signature scheme as the corresponding decision callback. Both reject timestamps more than five minutes away.

| Provider | Private command and callback |
| --- | --- |
| Slack | Configure `/trimtab-link` to POST to `<base>/slack/link`. The signed form supplies `command`, `user_id` and the code in `text`. Verify the untouched form body with `X-Slack-Request-Timestamp` and `X-Slack-Signature`. |
| Teams relay | Accept `trimtab-link <code>` in a private message. Derive `userId` from the authenticated provider sender. POST `{"command":"trimtab-link","code":"<code>","userId":"<sender>"}` to `<base>/teams/link`. Set `X-Trimtab-Teams-Timestamp` to epoch seconds and `X-Trimtab-Teams-Signature` to `sha256=` plus the hex HMAC-SHA256 of `<timestamp>:<raw-body>`. Use the same authenticated ID for decisions. |

Use one trusted workspace and signing authority per integration. Revoke existing mappings and cancel pending challenges before changing workspaces. [ADR 0056](decisions/0056-chat-ownership.md) explains the trust boundary.

## Release evidence

After a reported failure, **Open recovery incident** lets an approver review and submit an incident linked to the case. Its initial summary identifies the repository, PR, environment and artifact. Check existing incidents first. A rollback needs a separate governed proposal, a human decision and confirmation from the configured deployment path. To change a staging target, reject the action and request a new proposal.

Default tenants retain the merge-only workflow. To separate delivery from merge, pin one CI credential per tenant in the installation environment. `TRIMTAB_RELEASE_FEEDS` maps each tenant ID to `repo`, `environment` and `tokenHash` (hex SHA-256 of a dedicated agent token). The CI reporter must authenticate as that agent. Grant it no proposal rights. Pinning prevents another registered agent, a run or a rotated token from attesting the release. Rotate the hash together with the credential.

In a configured tenant, replace the reporting rule's `on: pr.merged` with `on: delivery.delivered`. Merge events no longer start rules there. Delivery gates block `issue.close`, `ticket.close` and reporting mail at proposal, approval and execution. Only the dedicated `clarifier` role can send questions earlier. Restrict its grants and disable all live customer mail in the pilot.

POST one JSON object per event to `/api/cases/:id/delivery`. Include `repo`, `pr`, `commit` (merged PR source head), `artifact` (`sha256:` and 64 lowercase hex characters), `environment` and `stage`. Send `tested`, `deployed`, `verified` then `delivered` in order. Exact retries return `recorded: false`. Out-of-order or conflicting evidence returns 409. A failure after deployment or verification takes `failed` then `rolled_back`, with a linked `incidentId` and distinct `restoredArtifact` on the latter. One artifact and PR per case are supported. The CI system attests the build provenance, health and recovery. No provider is configured by default.

For an isolated staging rehearsal, register signed n8n actions `deployment.promote` and `deployment.rollback`. Both accept an empty payload and an exact target containing `environment` set to `staging`, `repo`, `artifact` and `commit`. Grant only the designated agent those types. Queue both for human review and use workflows with only staging credentials. The receiving workflow must deduplicate the action UUID, check the digest and emit health evidence through the independent CI reporter. Rollback restores the prior deployment and leaves Git history unchanged. See [the fixture](../apps/server/test/delivery.test.ts).

### Docker Engine

The optional [Docker staging configuration](pilot-runbook.md#docker-staging) reserves those two action types. Omit their n8n definitions. Submit `tested` for the candidate container's exact `.Image` digest. Trimtab checks the enrolled pair and adds `provider`, `deploymentId` and `previousArtifact` to case evidence. Retrieve it through `GET /api/cases/:id/delivery`. CI retains responsibility for testing the image and tying it to the merged commit.

| Action | Exact target with an empty payload | What advances the case |
| --- | --- | --- |
| `deployment.promote` | `repo`, `environment: "staging"`, `commit`, `artifact` and `previousArtifact` from the tested event | Docker starts the candidate. Trimtab records `deployed` followed by `verified` or `failed`. An executed switch can still fail health. |
| `deployment.rollback` | The same repo, environment, commit and failed artifact, plus `restoredArtifact` equal to the previous image and `incidentId` linked to the case | A healthy probe on the restored baseline records `rolled_back` and the restored image. The merged commit remains in Git. |

The connector supplies `actionId`, `approvedBy` and the observed `health` on the outcome. The pinned reporter can submit `delivered` or a downstream `failed` after verification. CI cannot report a Docker switch, successful probe or rollback. The failed release stays undelivered after recovery. Prepare a new case and fresh candidate for a corrected release. See [the staging drill](../apps/server/test/staging.drill.ts).
