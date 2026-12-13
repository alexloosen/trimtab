# Reference

How Trimtab works in detail, and every command, setting and route. For a first look and the setup, start with the [README](../README.md).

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

## Command line

On Windows, if PowerShell refuses to run `npm` ("running scripts is disabled"), use `npm.cmd` or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.


| Command | Purpose |
|---|---|
| `npm run build` then `npm start` | Run Trimtab: one process serves the API and the console at http://127.0.0.1:4100, migrates the database on start, and restarts when an admin presses **Restart now** on the Setup page ([ADR 0033](decisions/0033-one-process-that-restarts-itself.md)) |
| `npm run dev` | For working on Trimtab: API server and console with hot reload, the console on http://127.0.0.1:5173. Not next to an installed service, which already has port 4100 |
| `npm run check` | Lint, typecheck and all tests (the tests need Postgres running; they use `DATABASE_URL_TEST` from `.env`, a database whose name ends in `_test`) |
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
| `npm run trimtab -- tenant add <id> --name "…"` · `tenant list` | Add a tenant with its own schema and audit log ([ADR 0021](decisions/0021-tenants-as-schemas.md)); every command takes `--tenant <id>`, the default tenant otherwise |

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

**Chat approvals (Slack & Microsoft Teams).** Configure per-tenant webhook URLs and HMAC signing secrets (`TRIMTAB_SLACK_WEBHOOK_URL`, `TRIMTAB_SLACK_SIGNING_SECRET`, `TRIMTAB_TEAMS_WEBHOOK_URL`, `TRIMTAB_TEAMS_SIGNING_SECRET`) and link approvers' Slack/Teams user IDs under **Account** or **Users**. Queued T2 actions deliver Block Kit / Adaptive Cards with interactive Approve and Reject buttons whose signed callbacks (`POST /api/integrations[/<tenant>]/slack|teams/interact`) record `channel: 'slack' | 'teams'` in the audit log; T3 actions link only into the console for four-eyes review.

**Shadow Mode & policy replay simulator.** Set `TRIMTAB_SHADOW_MODE=on` (and optionally `TRIMTAB_SHADOW_MATCH=mail.*,ticket.*`) to onboard existing agent workflows in observe-only mode: matching actions run while `action.evaluated` records `shadowed: true` with what Trimtab would have queued, denied, or tripped (`policy.change`, `workflow.write` and `halt` are never shadowed), summarized at `GET /api/policy/shadow-report` and on the **Policy** page. Before proposing or activating a policy change, admins can dry-run any draft YAML against up to 500 recent historical actions via `POST /api/policy/simulate` or directly inside the **Policy Editor**.

**Payload guardrails.** The Action Gateway deterministically scans outbound actions (`mail.send`, `mail.draft`, `pr.open`, `pr.comment`, `pr.review`, `issue.comment`, and all `n8n` webhooks, or custom patterns in `guardrails.match`) on both `propose` and `amend` for leaked secrets (AWS/GitHub/OpenAI/Anthropic/Google/Slack/Trimtab tokens, JWTs, PEM private keys, Bearer headers) and checksum-validated PII (Luhn credit cards, IBANs, SSNs, plus `guardrails.customPatterns`). By default secrets are denied (`limitedBy: 'guardrail'`) and redacted before anything is written to Postgres or the audit log, and PII escalates to `T3`. Configure `guardrails:` in policy YAML to adjust `secrets` / `pii` (`deny`, `escalate`, or `off`).

For setup and recovery, `npm run trimtab -- policy activate --reason "…"` activates the file at once, recorded as `system:cli`. The server's log and `policy status` say when the file and the active policy differ.

## Agents

Every agent is registered and proposes actions with its own bearer token. The audit log records the agent the token belongs to; a request body cannot claim another identity.

Admins register agents in the console under **Agents**, or with the CLI:

```powershell
npm run trimtab -- agent add clarifier --description "Asks customers follow-up questions"
```

The token is shown once and only its hash is stored. The console can also record what the agent runs on, a runtime and a model picked from that runtime's common models or typed; for an agent that connects with its own token this is a record for people, while for a role Trimtab starts (below) it decides what Trimtab starts it with.

**Over MCP** (Claude Code, Codex CLI, Gemini CLI, the Agent SDK, any MCP client): connect to `http://127.0.0.1:4100/mcp` with the header `Authorization: Bearer <token>`. The agent gets one tool per action type (`mail_send`, `ticket_create`, …) plus `open_case`, `action_status`, `case_actions`, `case_messages` and `case_pull_requests`; each tool's description says what the policy does with it. Step-by-step setup, including how to keep the agent from bypassing Trimtab: [docs/agents/claude-code.md](agents/claude-code.md).

**Over REST**, for integrations without MCP (e.g. n8n):

```powershell
$headers = @{ Authorization = "Bearer tt_…" }
$body = '{"caseId":"…","type":"mail.send","target":{"to":"customer@example.com"},"payload":{"subject":"…","body":"…"},"reason":"…"}'
Invoke-RestMethod -Method Post -Uri http://127.0.0.1:4100/api/actions -Headers $headers -ContentType application/json -Body $body
```

A paused agent's token is refused (`403`) until it is resumed; an unknown or rotated token gets `401`.

### External run reports

Use `GET /api/external-runs/capabilities` with the registered agent token before opening a case or locking a ticket. The current response is `{ "version": 2, "reporterId": "ticket-worker", "stepClaims": 1 }`. Check the expected reporter as well as the version. Reporting v2 requires migrations 039 and 040. [Step claims](#external-step-claims) require migration 041 and `stepClaims: 1`. Older servers can omit that capability or return 404.

`POST /api/cases/:id/external-runs` takes a complete observation from a registered agent token. The token selects the tenant and reporter. Human sessions and managed run tokens cannot report. The first accepted report binds the execution to that reporter and case. See the [n8n examples](pipeline.md#report-external-activity) and [ADR 0043](decisions/0043-external-run-reports.md).

| Field | Contract |
|---|---|
| `executionId` | Required. Unique within the tenant. Up to 128 ASCII letters, digits, dots, underscores, colons or hyphens, beginning with a letter or digit. |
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

Home, Cases and Agents refresh `GET /api/cases` every three seconds. The response includes the 100 most recently active cases plus any older case with a queued or running managed job or a running or waiting external attempt. `lastActivityAt` considers case creation, action updates, managed run transitions, PR updates and accepted external confirmations. Skips and duplicate reports never move a case.

- `latestRun` contains the managed run ID, agent ID, status, timestamps and stage of its own pipeline trigger, or null when no managed run exists.
- `externalRuns` contains every open attempt and the last non-skipped outcome. Each entry identifies the reporter, execution, attempt, reported agent, stage, status and receipt times. Only the workflow ID is included from `details`. `executionUrl` uses the configured n8n origin when available.
- `delivery` has the same shape as `GET /api/cases/:id/delivery`. It includes `separate`, an optional `merged` object with `repo` and `number`, and ordered `events`. A confirmed merge can appear before any release event. Only the pinned CI feed advances [release evidence](#release-evidence).

`GET /api/cockpit` adds up to eight `recentExternalRuns` with a terminal outcome, excluding skips. Home combines these with `recentRuns` from the managed runner and shows the most recent eight across both sources. The case header uses its detail feeds with the [same display rules](decisions/0046-case-activity.md).

**Contact lost** appears after four missed 15-second confirmations for a running external attempt. The elapsed time stops at the last report. Declared waits can last longer. Managed jobs show the time of the last recorded transition. **Console offline** indicates the browser or service connection was interrupted. Resources refresh on reconnect. Losing access clears previous results. Check the original execution before restarting or steering another run.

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
Use it after a callback and after a missed callback. Managed credentials cannot read this endpoint.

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

### External step claims

`POST /api/cases/:id/external-claims` starts a participating workflow attempt or records a skip. Use a registered agent token. The credential selects the tenant and reporter. A claim starts no managed job and confers no approval. Ordinary [external run reports](#external-run-reports) never claim a step.

| Field | Contract |
|---|---|
| `step` | Required stable step name, such as `implementation`. Start with a lowercase ASCII letter. Use up to 64 lowercase letters, digits, dots, underscores or hyphens. |
| `requestRevision` | Required positive integer up to 2147483647. Use the same value across polls and execution attempts. Increase it only for an intentional reopen or new request. |
| `executionId`, `attempt` | Required. Same limits and ownership as an external run report. Use a new execution ID for a fresh poll. |
| `workflowId` | Optional. Same format as the report's `details.workflowId`. Repeat it in subsequent reports. |

Returns `200` with one of four outcomes. See the [request example](pipeline.md#claim-a-step-before-starting-work).

| Response | Meaning |
|---|---|
| `{ "outcome": "start", "externalRunId": "<uuid>" }` | This attempt won the claim. Trimtab recorded sequence 1 as running with no confirmed agent. Continue at sequence 2. Use the UUID to link checks and proposals. |
| `{ "outcome": "already_running" }` | This revision already has a running or waiting attempt. A missing update never releases it. |
| `{ "outcome": "already_completed" }` | The PR opened by this revision's attempt has a confirmed merge. Delivery can still be pending or failed. |
| `{ "outcome": "needs_reconciliation" }` | The earlier outcome lacks proof, work is outstanding on a prior revision or the requested revision is stale and unknown. Inspect the source and case before proceeding. |

Only `start` allows a worker call. The other outcomes record a standalone `skipped` snapshot with the outcome as `skipReason`. The case returns `claim` with `step`, `requestRevision` and the initial `outcome` on the attempt. Its first `external_run.reported` audit entry contains the same fields. Replaying a skip returns its original outcome. Replaying a grant returns the current non-start outcome. Neither replay refreshes the attempt.

**Completion evidence.** The tracked PR must belong to a real executed publication attached to the winning attempt. Trimtab accepts the watcher's merged state or an executed real merge for the same case, repository and PR number with a 40- or 64-digit hexadecimal commit (`pr.merge` result `sha` or `github.pr.merge` result `mergeCommit`). A later review execution may merge that same PR. A summary, reported success, another PR, queued decision or simulated result cannot establish completion.

Only the original reporter can advance the revision. A higher revision can start after a confirmed merge or after a failed or cancelled attempt with no actions beyond rejected or compensated ones. A later execution of the same revision cannot take over. A new request still goes through action policy. See [ADR 0045](decisions/0045-external-step-claims.md).

Malformed input, identity overrides and sensitive identifiers return `400`. Missing or human credentials return `401`. A managed run token, paused agent or attempted ownership change returns `403`. A case outside the tenant returns `404`. A conflicting or superseded attempt, reused execution on another case or new start during a global halt returns `409`.

## Agent runs

Trimtab can start agents itself ([ADR 0010](decisions/0010-agent-runner-and-run-tokens.md)). `TRIMTAB_RUNNER` names the runtimes the server has: `claude-code` (Anthropic's Claude Code), `codex` (OpenAI's Codex CLI, for ChatGPT's models) and `gemini` (Google's Gemini CLI), each installed and logged in, or with its API key set, for the account that runs the server. An approver picks a role and a task on a case page under **Agent runs**. Each role is a file in [`agents/roles`](../agents/roles): a description, the tools it may use (in Claude Code's names), and its instructions. Trimtab starts the role's runtime headless with a token valid only for that run and that case, passed in the environment, never on the command line; the agent's process doesn't inherit the server's secrets. Everything the agent does outside goes through the MCP tools and the policy, as with any agent. Roles that write code (`implementer`, `reviewer`) work in a git worktree on the case's branch `agent/tt-<n>` and need GitHub configured. Runs are queued, limited in number (`TRIMTAB_RUN_CONCURRENCY`), time (`TRIMTAB_RUN_TIMEOUT_MINUTES`) and cost (`TRIMTAB_RUN_MAX_USD`), can be stopped from the case page, and are recorded with their runtime, model, result, turns, tokens and cost.

**Who works on what** ([ADR 0028](decisions/0028-runtimes-and-models-per-role.md)). Each role is a task of the pipeline, and an admin decides on the **Agents** page which runtime and model take it on: say Claude for implementing, a ChatGPT model through Codex for planning, and Gemini for a second opinion in review. Models are offered from each runtime's common ones (aliases such as `opus` or `pro` follow the maker's latest model), and any other name the runtime takes can be typed. A role file may set its own `runtime` and `model`; the page overrides it, every change is in the audit log, and runs already waiting keep what they were started with. Each runtime authenticates with its API key, entered on the **Setup** page, or with the server account's login where the program has one (Claude Code, `codex login`), or a cloud; only runtimes that can authenticate are offered ([ADR 0032](decisions/0032-one-way-to-give-runtimes-their-keys.md)). Each runtime is held to what it can enforce: Claude Code to the role's tool list, Codex to its sandbox (the worktree writable for roles that write code, read-only otherwise, no network), Gemini CLI to the role's tools mapped to its own. Codex and Gemini report tokens but no cost, so the assignment takes the model's prices per million tokens; under cost budgets, a role on them runs only with prices set.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-assignments-dark.png">
  <img alt="Agents with managed roles, assigned runtimes and models, an external client and missing permission links." src="images/agent-assignments-light.png">
</picture>

## Pipelines

With the runner on, Trimtab also decides who acts next ([ADR 0012](decisions/0012-pipelines-as-event-rules.md)). [`pipelines/customer-request.yaml`](../pipelines/customer-request.yaml) is a list of rules: when something happens on a case (a mail arrives, an action is carried out or rejected, a pull request is reviewed or merged), start a run of a given agent with a given task. The engine reads these events from the audit log, so a restart misses nothing. A case runs one agent at a time; later triggers wait, and a case stops after `maxRunsPerCase` runs so a person can take over. The case page shows the stage and every rule that fired, with what came of it; approvers can pause and resume a case's pipeline there. The pipeline says who acts; the policy still says what they may do, and mails to customers and merges still wait for a person. Validate the file with `npm run trimtab -- pipeline check`.

## Execution

Use `TRIMTAB_REQUIRED_REAL_ACTIONS` to require real connectors for a comma-separated list of exact types. Missing connectors hold approved work, including the corresponding undo types. See `GET /api/execution/holds` and the catalog. Audit completion mode is `real`, `internal` or `simulated`. Internal plan actions still advance the pipeline. An all-simulation demo can advance on simulated results. A mixed installation or one with strict requirements ignores simulated external completions.

A `pr.review` payload must carry `commit`. A `pr.merge` target requires `repo`, `pr`, `base` and `headSha`. Replace old unpinned actions after reviewing the current revision. For example, `TRIMTAB_PROTECTED_MERGES='{"example/app":{"checks":{"test":42},"reviewers":["independent-reviewer"]}}'` requires the named GitHub App check and independent formal approval on the exact commit. Use actual trusted IDs and branch protection. [ADR 0040](decisions/0040-reviewed-merge-targets.md) describes the checks and race boundaries.

See the [pilot runbook](pilot-runbook.md) for identity gateway sign-in, isolation and key rotation. [Release evidence](#release-evidence) covers separate deployment projects.

Every proposal is first checked against the connector catalog ([`packages/connectors`](../packages/connectors/src/action-types.ts)): its type must exist and its target and payload must match that type's schema, otherwise it is refused with a `400` naming every problem. Then the policy decides. Approved actions, whether approved by the policy or by a person, are carried out by the executor in the server process: `approved → executing → executed` or `failed`, each step in the audit log. Unless held by the installation controls, each action type runs through its real connector if configured, otherwise through a simulation that records the effect in the **Outbox** page. Real so far: mail (`mail.send` over SMTP, `mail.draft` into an IMAP folder), enabled by `TRIMTAB_SMTP_*` and `TRIMTAB_MAIL_FROM`, and GitHub (`git.push`, `pr.open`, `pr.comment`, `pr.merge`), enabled by `TRIMTAB_GITHUB_TOKEN` and `TRIMTAB_GITHUB_REPOS` (see [.env.example](../.env.example)). Sent mail carries the case reference `[TT-<n>]` in its subject, answers the customer's latest mail in the case (`In-Reply-To`/`References`), and is filed into the case's conversation; a retried execution does not send it twice. Every result has a one-line `summary` and says whether it was `simulated`.

On GitHub, agents never hold credentials ([ADR 0013](decisions/0013-github-connector-and-pull-request-tracking.md)). They commit in Trimtab's working copy of the repository (`<TRIMTAB_WORKSPACE_DIR>/<owner>/<name>`, a clone you create once) and propose `git.push` with the branch and the exact commit; Trimtab pushes that commit, never forced, with its own token. Pull requests are opened as drafts unless `draft: false`. Trimtab then watches every pull request a case opened: comments, reviews and the merge appear on the case page, and agents read them with `case_pull_requests`.

## Stopping things

Three kill switches stop everything in their scope at once ([ADR 0014](decisions/0014-kill-switches.md)), each with a reason that goes into the audit log:

- Approvers can **pause an agent** on **Agents**. Trimtab refuses its tokens, stops its managed runs and holds its approved actions until it is resumed. An external worker can keep running after its reports stop.
- Approvers can **pause the pipeline** in the top bar or on a single case. New pipeline runs stop and rules that fire meanwhile are recorded as skipped. Existing runs continue.
- Admins can **halt everything** in Trimtab from the top bar. Managed runs stop and approved actions wait. Agents can still propose work. Actions the policy would allow wait in the inbox.

Use the source system to stop external workflows. **Stop run** affects a single managed run. **Restart case** cancels managed runs, skips pending triggers and resumes the case pipeline. Review the listed decisions and any open executions before restarting.

A banner on every page shows what is stopped, by whom and why. Resuming replays nothing: the inbox shows what waits. The CLI flips the same switches when the console is unreachable.

## Undoing

Every step can be undone ([ADR 0017](decisions/0017-compensations-and-rollback.md), [ADR 0027](decisions/0027-undo-every-step-and-link-its-commits.md)). The connector that carried an action out knows how to undo it from what it recorded, and says so before anyone asks. Some steps are put back as they were: a push goes back to the previous commit (or the branch is deleted), a pull request is closed, a comment or a draft deleted, a policy change undone by activating the version before it again, a simulated effect undone in the outbox. Others can only be answered, because people may have seen them: a merge gets a commit on its base branch that reverts it, and a sent mail a retraction to the same recipient in the same thread, with text the person writes. Answering is no way back, so a sent mail or a merge is never T1: an action the policy rates T1 that Trimtab can't put back counts as T2, and the shipped policy rates the answers like what they answer. A read has nothing to undo. On a case's page under **Undoing**, an approver undoes one action, rolls the case back to before one step (that step and everything after it, newest first), or rolls back the whole case; rolling back pauses the case's pipeline first and names what can't be undone. Undoing is itself an action (`<type>.undo`), proposed by Trimtab's own agent `trimtab` for the person who asked, rated by the policy and carried out by the executor, also while the original agent is paused. Undoing fails, with the reason, where the world moved on since: a branch someone pushed to, a revert that conflicts with a later change, a policy that was changed again.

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

### Approving by email reply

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
| `POST` | `/auth/login` · `/auth/logout` | anyone · logged in | Start or end a session (`userId`, `password`, optional `tenant`); browsers then name the tenant in `x-trimtab-tenant` |
| `GET` · `POST` | `/auth/first-admin` (`setupCode`, `id`, `displayName`, `password`) | anyone | Whether the installation still needs its first admin; create it with the setup code and log in ([ADR 0030](decisions/0030-first-admin-in-the-console.md)) |
| `GET` | `/auth/session` | logged in | The current user and tenant |
| `GET` | `/auth/tenants` | anyone | The tenants this browser is logged in to |
| `POST` | `/auth/password` | logged in | Change one's own password (`currentPassword`, `newPassword`) |
| `POST` | `/auth/contact` | logged in | Set one's own `email` (or `null`) and `notifyByEmail` |
| `GET` | `/context-packs` (`?all=true` for full history) | auditor | Active shared project context packs (or full version history) |
| `POST` · `DELETE` | `/context-packs` · `/context-packs/:name` | admin | Publish a new immutable context pack version (tenant-wide or repo-scoped) or archive an active pack, audited with SHA-256 digest |
| `GET` | `/cockpit` | auditor | Decisions, managed runs, recent external outcomes, 24h spend and budget, paused agents and 30-day delivery metrics |
| `GET` | `/cases` | auditor | [Case activity](#case-activity), action counts and release status |
| `GET` | `/cases/:id` · `/cases/:id/actions` · `/cases/:id/artifacts` · `/cases/:id/verifications` | auditor | Case details, actions, structured Git/ticket artifacts, and verification evidence (checks, diff stats, preview URLs, screenshots) |
| `POST` | `/cases/:id/verifications` | agent or approver | Record a structured verification artifact on a case (run-scoped for agents; also exposed via MCP `report_verification`), audited as `verification.recorded` |
| `PATCH` | `/cases/:id` | approver | Attach or update a case's external ticket `url` and `externalRef` (e.g. ClickUp or GitHub issue), audited as `case.updated` |
| `GET` | `/cases/:id/messages` · `/cases/:id/pull-requests` | auditor | A case's conversation; its pull requests with comments, reviews and merge |
| `POST` | `/cases/:id/notes` | approver | Record a human steering note on the case (`text`, optional `startRole` and `repo` to start a run immediately) |
| `POST` | `/cases/:id/restart` | admin | Cancel active managed runs, unpause the case pipeline, optionally reject queued actions and start a fresh run (`agentId`, `task`, `repo`, `clearQueued`). External workflows keep running. |
| `DELETE` | `/cases/:id` | admin | Delete a case and its operational rows while preserving the append-only audit log (`case.deleted`); refuses cases that activated a policy version |
| `GET` · `POST` | `/pull-requests/:id/inspect` · `/review` | auditor · approver | Inspect files, commits and checks. Use `?patches=false` for a summary. Post `verdict` (`comment`, `approve` or `changes_requested`), `body` and the displayed `headSha` for formal reviews. Check the returned `kind` for a comment fallback. |
| `GET` · `POST` | `/cases/:id/runs` | auditor · approver | A case's agent runs; start one (`agentId`, `task`, optional `repo`) |
| `GET` | `/external-runs/capabilities` | registered agent | Check the reporting version and authenticated reporter before opening a case. |
| `GET` · `POST` | `/cases/:id/external-runs` | auditor · registered agent | Read observed attempts or [report a snapshot](#external-run-reports). Reports start no jobs and supply no decision or verification evidence. |
| `POST` | `/cases/:id/external-claims` | registered agent | [Claim a step](#external-step-claims) before invoking an external worker. Only `start` grants a new attempt. |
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
| `POST` | `/cases` | agent or approver | Open a case (`title`, optional `source`, `externalRef`, `url`, `description`). If `description` is set, it is stored as the case's opening brief message. With an `externalRef` (e.g. `clickup:<task id>` or `owner/repo#42`) that a case has already, that case comes back with `200` instead: one ticket, one case ([ADR 0026](decisions/0026-cases-for-things-in-other-systems.md)) |
| `POST` | `/actions` | agent | Propose an action as the agent of the token (`caseId`, `type`, `target`, `payload`, `reason`, optional `compensation`, and `callbackUrl` for an n8n workflow waiting for the outcome); the policy decides at once |
| `GET` | `/actions?status=&caseId=` · `/actions/:id` · `/actions/:id/review-gate` | auditor | Actions, oldest first; `plan.review` targets require `planActionId` and `planRevision` ([ADR 0039](decisions/0039-action-revisions.md)). Automated plan-review status & findings for `plan.propose` ([ADR 0037](decisions/0037-structured-plans-and-plan-review.md)) |
| `GET` | `/actions/:id/outcome` | original external proposer | [Recover a callback](#workflow-recovery) with the action ID, without requesting another execution |
| `POST` | `/cases/:id/external-runs/:runId/confirm-stopped` | admin | [Confirm a stop without an effect](#workflow-recovery) using the reviewed report sequence and evidence |
| `POST` | `/actions/:id/approve` · `/actions/:id/reject` | approver | Supply the displayed `revision` and optional `comment`. Missing or stale revisions return 409. Refresh and review before retrying. |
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
| `GET` · `POST` | `/users` | admin | List users; create one (`id`, `displayName`, `role`), its password returned once |
| `PATCH` | `/users/:id` | admin | Change `role` or `status` |
| `POST` | `/users/:id/reset-password` | admin | New random password, returned once |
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

## Audit log

Each entry contains the SHA-256 hash of its content and the hash of the previous entry. The content is serialized as canonical JSON before hashing. An entry is always written in the same transaction as the change it records. An advisory lock makes concurrent writers form one gapless chain. A database trigger blocks `UPDATE`, `DELETE` and `TRUNCATE`.

The chain detects changed, removed and reordered entries. On its own it can't detect cut-off newest entries or a log that was edited and completely re-hashed. For that the server **anchors** the newest entry's number and hash outside the database: at startup, every 15 minutes and on shutdown, into `data/audit-anchors.jsonl` by default ([ADR 0008](decisions/0008-audit-anchoring.md)). Verification checks the chain and every anchor. Point `TRIMTAB_ANCHOR_FILE` at a different disk or share than the database; the anchors are only as trustworthy as their separation from it.

## Release evidence

After a reported failure, **Open recovery incident** lets an approver review and submit an incident linked to the case. Its initial summary identifies the repository, PR, environment and artifact. Check existing incidents first. A rollback still needs a separate governed proposal, a human decision and a CI report.

Default tenants retain the merge-only workflow. To separate delivery from merge, pin one CI credential per tenant in the installation environment. `TRIMTAB_RELEASE_FEEDS` maps each tenant ID to `repo`, `environment` and `tokenHash` (hex SHA-256 of a dedicated agent token). The CI reporter must authenticate as that agent. Grant it no proposal rights. Pinning prevents another registered agent, a run or a rotated token from attesting the release. Rotate the hash together with the credential.

In a configured tenant, replace the reporting rule's `on: pr.merged` with `on: delivery.delivered`. Merge events no longer start rules there. Delivery gates block `issue.close`, `ticket.close` and reporting mail at proposal, approval and execution. Only the dedicated `clarifier` role can send questions earlier. Restrict its grants and disable all live customer mail in the pilot.

POST one JSON object per event to `/api/cases/:id/delivery`. Include `repo`, `pr`, `commit` (merged PR source head), `artifact` (`sha256:` and 64 lowercase hex characters), `environment` and `stage`. Send `tested`, `deployed`, `verified` then `delivered` in order. Exact retries return `recorded: false`. Out-of-order or conflicting evidence returns 409. A failure after deployment or verification takes `failed` then `rolled_back`, with a linked `incidentId` and distinct `restoredArtifact` on the latter. One artifact and PR per case are supported. The CI system attests the build provenance, health and recovery. No provider is configured by default.

For an isolated staging rehearsal, register signed n8n actions `deployment.promote` and `deployment.rollback`. Both accept an empty payload and an exact target containing `environment` set to `staging`, `repo`, `artifact` and `commit`. Grant only the designated agent those types. Queue both for human review and use workflows with only staging credentials. The receiving workflow must deduplicate the action UUID, check the digest and emit health evidence through the independent CI reporter. Rollback restores the prior deployment and leaves Git history unchanged. See [the fixture](../apps/server/test/delivery.test.ts).
