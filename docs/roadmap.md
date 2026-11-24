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
- **Agents and policies aren't tables yet:** `agentId` is a free identifier; policies come in phase 1.

## Phase 1 – Gateway, policies, approval inbox
- API authentication. Until then the API only listens on `127.0.0.1`.
- Anchor the latest audit hash outside the database at regular intervals, e.g. in a file or an email. That also exposes truncation of the newest entries, which the hash chain alone can't detect.
- Policy format (YAML) and evaluator with risk tiers T0–T3, capabilities and budgets.
- MCP server with the first tools (`ticket.*`, `mail.draft`, `mail.send`, `git.*` as stubs).
- Web console: inbox with approve, reject and edit, plus case view and audit view.
- Approval by email reply.
- **Done when:** a test agent triggers a T2 action via MCP, it lands in the inbox and is executed only after approval.

## Phase 2 – Reference pipeline end to end
- `mail` connector (IMAP/SMTP against a dedicated test mailbox) and `github` connector.
- Pipeline engine and `pipelines/customer-request.yaml` (see [concepts](concepts.md#reference-pipeline-customer-request--feature)).
- Agent roles `intake`, `clarifier`, `planner`, `implementer`, `reviewer`.
- **Done when:** a real email to the test mailbox ends as a shipped feature in a demo app, with every action and approval traceable.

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
