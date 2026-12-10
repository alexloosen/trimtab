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
6. ✅ **Agents on Claude Code, Codex CLI or Gemini CLI** (2026-11-27). [ADR 0028](decisions/0028-runtimes-and-models-per-role.md): `TRIMTAB_RUNNER` lists the runtimes a server has; a role file may name its runtime and model, and an admin assigns each role a runtime and model on the Agents page (audited as `agent.assigned`, migration 023). Runs record runtime, model and tokens; for Codex and Gemini, which report no cost, prices per million tokens on the assignment turn tokens into cost, and runs on them are refused under cost budgets without prices. As built: `ClaudeCodeLauncher`, `CodexLauncher` and `GeminiLauncher` share one process helper (`runner/agent-process.ts`); they are tested against a stand-in program, not yet against the real Codex and Gemini CLIs, which is the first thing to do on a server that has them.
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

1. **Role improvement proposals from human corrections.**
   - Analyze recurring patterns across `action.amended` and `action.rejected` entries per agent role and draft concrete proposed edits to `agents/roles/<id>.md` with linked examples as evidence. Applying a role update goes through human approval and is recorded in the audit log.
2. **Interactive chat approvals (Slack & Microsoft Teams).**
   - Deliver T2 approval cards (summary, diff/mail excerpt, Approve / Reject buttons) to Slack or Teams with verified user mapping (`channel: slack | teams`). T3 actions still link into the console for four-eyes review.
3. **Shadow Mode & policy dry-run simulator.**
   - Observe-only mode per tenant or rule set that evaluates and logs what Trimtab *would* have queued, denied, or tripped without blocking live traffic, producing an onboarding impact report.
   - Replay simulator on the **Policy** page: test a draft YAML policy against the last *N* historical actions before proposing a `policy.change`.
4. **Deterministic payload guardrails (secret & PII scanning).**
   - Built-in deterministic scanners in the Action Gateway to detect leaked secrets (API keys, private keys, tokens) and configurable PII patterns in outbound actions (`mail.send`, `pr.open`, `pr.comment`, webhooks), denying or escalating them to `T3` before anything leaves the system.
