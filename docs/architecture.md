# Architecture

Target architecture. What exists today is listed in the [roadmap](roadmap.md).

```
 External systems           Trimtab                                     Agents
 ────────────────    ┌──────────────────────────────────────┐     ─────────────────
 Email (IMAP/SMTP) ◄─┤ Connectors ◄── Action Gateway ◄──────┼──── MCP tools
 GitHub / GitLab   ◄─┤                 │  ▲                 │     (the agents'
 Jira / ClickUp    ◄─┤                 ▼  │                 │      only tools)
 n8n (webhooks)    ◄─┤          Policy Engine               │
 Build/Deploy      ◄─┤          (capabilities, budget,      │     Agent Runner
                     │           risk tier)                 │     (Claude Agent SDK /
                     │                 │                    │      Claude Code, own
                     │     auto ┌──────┼──────┐ deny        │      worktrees, no network,
                     │          ▼      ▼      ▼             │      no secrets)
                     │    execute  Approval   Audit log     │
                     │             inbox      (hash chain)  │
                     │                 │                    │
                     │   Pipeline Engine (state machine)    │
                     │   Incident Manager · Kill Switch     │
                     │   Reports (AI Act, auditors)         │
                     └──────────────┬───────────────────────┘
                                    ▼
                          Web console + notifications
                          (email, later Signal/Teams)
```

## Building blocks

- **[Approval identity](decisions/0056-chat-ownership.md)** ties the deployment's signed MFA subject to a local tenant account. Gateway or project restrictions keep decisions in the console. Elsewhere, the chat service verifies signed replies and the session owner confirms the returned account. Only verified mappings participate in the locked decision check.
- **[Docker staging](decisions/0057-docker-staging.md)** is an opt-in connector for an operator-enrolled pair of containers. The delivery service checks the CI release and linked incident. The connector checks the real slots and observes health. The execution store records the resulting delivery evidence and approval references in the transaction completing the action.

- **Action gateway:** the only place where anything has an external effect. Agents get their tools as an **MCP server** from Trimtab and nothing else. Every tool call becomes an action that the policy engine decides on. That makes the governance work for any agent that speaks MCP: Claude Code, Codex CLI, Gemini CLI, the Agent SDK and third-party agents.
- **Policy engine:** checks capabilities, budgets and risk tier and returns `allow`, `queue` or `deny` with a reason. Policies are written in YAML; the active version and its history live in the database ([ADR 0018](decisions/0018-policy-versions-in-the-database.md)), seeded from the file in the repository, and services read the active version whenever they decide.
- **Connectors:** each wraps one system, with execution and compensation, and describes what it reaches (never its secrets) for the console's settings pages, where admins configure them, run dry-run connection tests before saving, and apply changes via per-tenant live reload ([ADR 0029](decisions/0029-setup-page-and-models-to-choose-from.md), [ADR 0034](decisions/0034-structured-configuration-and-live-reload.md)). The n8n connector is the glue for everything that has no dedicated connector yet, which also lets an existing agent pipeline be put under Trimtab's governance.
- **Pipeline engine** reacts to events such as new mail, human decisions and merged PRs. [Action revisions](decisions/0039-action-revisions.md) bind plan reviews to the material version of an action. [Merge triggers](decisions/0040-reviewed-merge-targets.md) retain the reviewed PR, base and head across restarts. Protected repositories require independent evidence from GitHub.
- **[Decision readiness](decisions/0066-decision-readiness.md)** uses the same service checks for the inbox, case summaries and approval notices. A human change request records the verdict and rejects matching queued merges in one transaction. When the workflow owns the decision, its existing callback delivers the instructions. Stalled reviews and missing policy grants surface directly on the case with recovery controls, approvers can override automated-only review findings by approving the exact commit, and `POST /pull-requests/:id/merge-proposal` queues a governed, human-gated `pr.merge` when a reviewed PR has no pending merge.
- **External run reports** let a registered workflow send observations to `CaseService` before any proposal. The [external run store](decisions/0043-external-run-reports.md) updates the attempt and its audit trail together. Action and verification stores [bind evidence at creation](decisions/0044-external-attempt-evidence.md) under a shared lock on the active attempt. The console follows those links to each PR and artifact. The pipeline engine ignores observations.
- **[External step claims](decisions/0045-external-step-claims.md)** coordinate participating workflows before work starts. Under a case lock the store reads the earlier attempt and its linked PR, evaluates the claim and records a start or skip with its audit entry. A unique index allows one grant per case, step and request revision in each tenant. Passive reporting, action decisions and delivery evidence remain independent.
- **[Poll selection](decisions/0060-poll-selection.md)** lets the source supply its ordered ticket references. The store checks grants and holds in the reporter's project before returning a position. The subsequent locked claim checks eligibility again. The initial audit entry retains the reported trigger and queue conditions through later heartbeats.
- **[Case activity](decisions/0046-case-activity.md)** combines managed runs, external attempts, action counts and release evidence in one case list query. Home, Cases and Agents poll that list. The case header applies the same presentation rules to its detailed feeds. Contact warnings are local to the console and cannot change a claim.
- **[Case resolution](decisions/0065-case-resolution.md)** uses the executor follow-up loop to find eligible replies. `TicketService` checks the receipt and requests a separate governed close. The n8n connector reads back the result. The execution store commits the close and audit evidence in one transaction. Migration 051 adds the observation, resolution and request revision to the case.
- **[Recovery](decisions/0047-workflow-recovery.md)** separates transport failures, worker confirmation and action outcomes. The database projects current attempts on every read. A callback wakes the waiting workflow, which reads its own outcome by ID. Administrator reconciliation locks the case and checks the reviewed sequence.
- **[Guided workflows](decisions/0048-guided-workflows.md)** use one browser-safe mapper, an authenticated service and a connection store. The n8n exports include no credentials. The existing policy service evaluates the reserved write, the connector reaches only the verified n8n origin and a transaction binds the executor receipt to its action. The service expires pending approvals independently of client polling.
- **[Shared installation](decisions/0049-shared-distribution.md)** packages one supervised server with its browser assets. A workstation holds a session, while n8n holds its reporter credential. Server-side jobs outlive every browser. [Unattended startup](decisions/0050-unattended-startup.md) requires the existing database volume and settings key. The supervisor handles administrator restarts and the service manager handles failures.
- **[Windows LAN pairing](decisions/0058-lan-pairing.md)** is an optional HTTPS listener in a separate process. It accepts a single address on the selected private subnet and forwards to the loopback server. A desktop checks the server certificate once and then signs in through Chrome. Managed deployments keep their own HTTPS endpoint and identity gateway.
- **Agent runner:** starts agent runs in isolation, in their own worktrees or containers, on the runtime and model an admin chose for the role: Claude Code, Codex CLI or Gemini CLI ([ADR 0028](decisions/0028-runtimes-and-models-per-role.md)). Host PR worktrees prefetch blobless diff objects, disable Git LFS filters inside sandboxes, keep `.git` read-only by committing through a run-scoped `git_commit` MCP tool, and fail empty revision or review runs instead of marking them succeeded. It meters tokens and cost against the budget and attaches every run to the case as an artifact.
- **Approval inbox:** the web console shows the queue. Each action is shown with context: case, the agent's reason, diff or mail draft, risk rationale. One click approves, rejects or edits it. A notification also goes out by email, and replying "ok" or "no" counts as the decision.
- **Kill switch and rollback:** agents, pipelines or everything can be paused instantly. A rollback undoes a case's actions, or those from one step on, newest first: what can be put back is put back, and what can't (a merge, a sent mail) is answered with a counter-action such as a revert commit or a retraction ([ADR 0027](decisions/0027-undo-every-step-and-link-its-commits.md)). Whatever cannot be undone is listed as a manual task.
- **Incident manager:** an incident collects detection, containment, fix and postmortem, and ends with a proposed policy change.
- **Reports:** evidence for auditors, insurers and works councils: agent inventory, active policies, approval statistics, incidents and audit log integrity, computed from the audit log and traceable to its entries ([ADR 0025](decisions/0025-evidence-reports.md)).

## Tech stack

- **TypeScript on Node.js** in an npm-workspaces monorepo. Node runs TypeScript directly (type stripping); `tsc` only type-checks.
- **Fastify** for the API, **PostgreSQL** for state and the audit log, plain SQL migrations.
- **React + Vite** for the web console, plain CSS with light and dark mode, no UI framework. In production the API server serves the built console.
- **Claude Agent SDK** for custom agent roles, **Claude Code** in headless mode for implementation (planned). Both get only the Trimtab MCP server as their tool.
- **Deployment:** Docker Compose, runnable on premises.

## Layout

Existing parts are marked with ✅.

```
apps/console     ✅ Web console
  src/lib            data loading, refresh, hash routing
  src/components     shell, action card, PR inspector, traceability bar, verification evidence, timeline, policy editor
  src/views          one file per page: cockpit, inbox, cases, case, outbox, agents, incidents, users, account, audit, policy, reports, settings, login
apps/server      ✅ Server process and CLI
  src/services       use cases: actions, cases, verifications, context packs, agents, users, auth, execution, audit; secrets (tokens, passwords)
  src/routes         REST adapter: one Fastify plugin per area, caller identification and guards, error mapping
  src/mcp            MCP adapter for agents: tools generated from the catalog + report_verification, served at /mcp
  src/mail           Mail ingress: IMAP watcher and parsing; threads incoming mail into cases
  src/github         Pull request and GitHub Issues ingress: polls tracked PRs and labeled issues
  src/runner         Agent runner adapters: role definitions, launcher strategies (Claude Code, Codex, Gemini), Docker container sandbox (ADR 0036)
  src/app.ts         wires services to the adapters
  src/server.ts      starts the server: migrates, assembles each tenant, serves (ADR 0033)
  src/main.ts        the supervisor npm start and the service run: restarts server.ts on request
docker/          ✅ Reference agent sandbox Dockerfile (ADR 0036)
packages/core    ✅ Domain model: actions, cases, artifacts, verifications, context packs, agents, users, roles, audit chain, errors (pure)
packages/db      ✅ Postgres: migrations and one store per area (all SQL)
packages/policy  ✅ Policy parser, browser-safe codec, and evaluator (pure), with capabilities, budgets, path globs, and verification evidence rules
packages/pipeline ✅ Pipeline parser, event catalog, and rule matching (pure, LLM runs & deterministic proposals)
packages/connectors ✅ Connector interface, action type contracts, catalog, simulated outbox, mail (SMTP/IMAP), GitHub (git push, pull requests), n8n webhooks; later gitlab, jira
agents/roles/    ✅ Role definitions: tools and instructions per agent role (ADR 0010)
pipelines/       ✅ Pipeline definitions (customer-request.yaml)
policies/        ✅ Policy files
```

Each tenant's data lives in a Postgres schema of its own; services get that tenant's pool, whose connections work in its schema only ([ADR 0021](decisions/0021-tenants-as-schemas.md)). A request flows in one direction: route (validates input, determines the actor) → service (checks the catalog, applies the policy, orchestrates) → store (SQL and the audit entry, in one transaction). Approved actions are picked up by the executor, which calls the connector the catalog names and records the result the same way. The MCP server is another adapter next to the routes, in `apps/server/src/mcp`, calling the same services.

## Open design decisions

1. **Policy language:** custom YAML (simple, readable for non-developers) or OPA/Rego or Cedar (powerful, standard). Proposal: custom YAML mapped onto a small evaluator; switching later remains possible.
2. **Agent isolation.** Personal installations can use host worktrees or the optional [container sandbox](decisions/0036-containerized-agent-sandbox.md). [Mandatory isolation](decisions/0055-isolated-runs.md) overrides role settings. The runner persists the boundary and PR snapshot, prepares an independent checkout and starts a digest-pinned, non-root container on an inspected internal bridge. An isolated model proxy and the MCP gateway handle separate requests. The action service checks a run's proposal against the live checkout. Git verifies exported commits in a temporary bare repository before the connector can push the approved SHA.
3. **Console audience:** a single operator first, or several roles right away (operator, approver, auditor). Proposal: put the role model into the data model, but build the UI for one person first.

## Project access

[ProjectAccess](../apps/server/src/services/project-access.ts) evaluates deployment grants alongside the authenticated principal's current role. In a restricted tenant, routes default to tenant-wide authority. Routes handling individual work declare the resource they need. The [project store](../packages/db/src/project-store.ts) resolves its repository through the stored case. REST and MCP use the same rules. List queries filter authorized repositories before applying limits. Startup checks the configured repositories against current cases and their recorded openings, including cases later deleted.

The [action store](../packages/db/src/case-action-store.ts) locks the current revision for each decision. For two-person approvals it checks both voters against active accounts and project grants. Each vote and its audit event commit together. Only the final decision releases the action. See [ADR 0052](decisions/0052-project-access.md) for the trust placed in tenant administrators and the deployment owner.

## Data handling

[Core guardrails](../packages/core/src/guardrails.ts) scan JSON values, keys and free text. Services reject unsafe references and apply deployment restrictions. Action rating filters the rationale with the policy locked for that decision. Stores filter narrative fields before inserting them and calculate evidence hashes from the stored representation. The audit store filters the event payload before computing its hash inside the write transaction.

The console reads execution details from the authorized action for new events and supports the older event format. The reporting service filters exported text before calculating the report hash. Recovery preserves stored history exactly. See [ADR 0053](decisions/0053-data-boundary.md) and the [data inventory](data-handling.md).

## Worker and evidence boundaries

The [case history store](../packages/db/src/case-history-store.ts) projects selected audit events in sequence order. The service adds local controller state to managed run snapshots. External reports keep their authenticated reporter separate from the reported agent. Migration 048 adds durable, versioned holds on a case and step. The [claim store](../packages/db/src/external-run-store.ts) serializes a hold and a grant on the same case row. See [ADR 0059](decisions/0059-case-oversight.md).

Migration 049 binds cooperative controls to the winning attempt. The [worker command service](../apps/server/src/services/worker-command-service.ts) builds targets from the grant and uses the existing action and policy path. The internal connector authorizes collection. The [command store](../packages/db/src/worker-command-store.ts) checks the authenticated reporter, command ID, hold and source version when applicable. It records each transition and its audit entry together. [ADR 0061](decisions/0061-cooperative-worker-commands.md) explains the handoff race and why unversioned sources keep manual repair.

The case summary groups by case after project filtering. Attention includes outstanding checks and approvals beyond the recent activity window. Cost uses one current measurement per started managed run or external attempt. The next-start explanation calls the same evidence and repeat checks as the claim path. These reads cannot grant work.

The [worker templates](../apps/console/src/lib/worker-template.ts) call the same API as direct clients. Their parent supplies its own workflow and execution IDs. The bearer token binds the tenant and actor. An expected worker header can reject a credential mismatch. The action store serializes keyed retries on the attempt and compares the first proposal's audit evidence before rating any new action. See [ADR 0062](decisions/0062-shared-ticket-workers.md).

For the [implementation workflow](decisions/0064-implementation-scheduler.md), n8n schedules the poll and waits on proposals. The worker performs the build and reports its checks. Trimtab authorizes starts and governs writes. The direct alternative runs only in the [comparison tests](../apps/server/test/implementation-routes.test.ts).

Migration 050 stores selected n8n nodes and versioned links to external runs. The [reader](../packages/connectors/src/n8n-discovery.ts) projects workflow metadata from a server-configured endpoint. The [step service](../apps/server/src/services/workflow-step-service.ts) verifies the definition, reporter and eligible write before activation and at each start. The [step store](../packages/db/src/workflow-step-store.ts) binds evidence in the report transaction and enforces the selected write inside the proposal transaction. [ADR 0063](decisions/0063-workflow-step-evidence.md) describes the coverage limits.

The server takes the [installation lock](decisions/0041-operational-safety.md) before migration and startup recovery. Tenant workers check interrupted connector attempts against [specific receipts](decisions/0054-effect-recovery.md). The action UUID identifies the effect. Each dispatch adds an attempt number. Recovery retains that attempt. Unconfirmed effects stay visible in readiness and the case until an authorized administrator records evidence.

The producing transaction queues approval mail, chat notices, PR notices and artifact indexing in Postgres. A [separate worker loop](../apps/server/src/services/followup-service.ts) claims due jobs by lease, rechecks eligibility and records results independently of execution. A workflow resume uses a one-shot reservation because repeating it could advance another workflow.

The [offline recovery service](../apps/server/src/services/recovery-service.ts) takes the same lock without starting workers. It checks every tenant's history, independent anchors and encrypted settings. The Postgres adapter imports an exported snapshot for the dump and restores only into a new disposable database. [ADR 0051](decisions/0051-offline-recovery.md) defines the manifest and the checks before and after migration.

[ADR 0042](decisions/0042-pilot-boundaries.md) covers deployment-owned identity mappings, isolation and the CI reporter. The release service validates the authenticated feed and the store locks the case and merged pull request before advancing evidence and appending the event. Delivery rules consume the resulting audit entry. Staging requests use the existing governed n8n connector.
