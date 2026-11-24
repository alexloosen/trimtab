# Roadmap

Concepts are in [concepts.md](concepts.md), the target architecture in [architecture.md](architecture.md).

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
7. **Pipeline engine** ([ADR 0012](decisions/0012-pipelines-as-event-rules.md)). `pipelines/customer-request.yaml` maps case events to agent runs: new mail → intake; ticket created → clarifier; customer reply → clarifier; spec approved → implementer; PR opened → reviewer; PR merged → intake (report back). The console shows each case's stage and lets an approver pause a case's pipeline.
8. **End to end.** Demo app, real mailbox, a script that resets the demo, a recorded run meeting the done criterion, and a guide to reproduce it.

## Phase 3 – Damage control
- Compensations for all T1 actions and rollback per case.
- Kill switch per agent, per pipeline and global, in the console and via CLI.
- Rate limits, circuit breaker and simple anomaly rules.
- Hard budget limits (cost per run, per day and per pipeline).
- **Done when:** a deliberately broken agent that drafts mails in a loop is stopped automatically and an incident is opened.

## Phase 4 – Incidents and trust ramp
- Incident flow with a postmortem template and a proposed policy change.
- Trust ramp: statistics per action kind and downgrade proposals.
- Policy changes themselves as T3 actions with approval.

## Phase 5 – Evidence and multi-tenancy
- Reports: agent inventory, policies, approvals, incidents and audit log integrity, as PDF or HTML.
- Multi-tenancy (one policy set per tenant).
- Put an existing, already running agent pipeline under Trimtab's governance through the n8n connector.

## Phase 6 – On-premises kit
- Jira and GitLab connectors, installation guide for on-premises operation.
- Policy templates for common requirements (GDPR, works council co-determination).
