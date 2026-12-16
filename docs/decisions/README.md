# Architecture decision records

One short record per decision a newcomer would otherwise question. Records are never rewritten after they are accepted; a later decision supersedes an earlier one and says so.

| # | Decision | Status |
|---|---|---|
| [0001](0001-hash-chained-audit-log.md) | Hash-chained, append-only audit log in Postgres | Accepted |
| [0002](0002-typescript-via-type-stripping.md) | Run TypeScript directly on Node, without a build step | Accepted |
| [0003](0003-policy-as-yaml.md) | Policies as YAML files with a small custom evaluator | Accepted |
| [0004](0004-identities-and-authentication.md) | Local accounts with sessions for humans, tokens for agents | Accepted |
| [0005](0005-mcp-over-streamable-http.md) | Agents connect through an MCP server over Streamable HTTP | Accepted |
| [0006](0006-execution-and-outbox-connector.md) | Executor with connectors; a simulated outbox comes first | Accepted |
| [0007](0007-capabilities-and-budgets.md) | Capabilities and budgets in the policy | Accepted, budgets superseded in part by 0016 |
| [0008](0008-audit-anchoring.md) | Anchor the audit log outside its database | Accepted |
| [0009](0009-inbound-mail-and-conversations.md) | Inbound mail opens and continues cases | Accepted |
| [0010](0010-agent-runner-and-run-tokens.md) | Trimtab starts agents itself, each run with its own token | Accepted, extended by 0028 |
| [0011](0011-human-decisions-outside-the-console.md) | Editing before approving, and approving by email reply | Accepted |
| [0012](0012-pipelines-as-event-rules.md) | Pipelines as event rules that start agent runs | Accepted |
| [0013](0013-github-connector-and-pull-request-tracking.md) | GitHub connector and pull request tracking | Accepted |
| [0014](0014-kill-switches.md) | Kill switches: agent, pipeline, everything | Accepted |
| [0015](0015-circuit-breakers-and-incidents.md) | Circuit breakers open incidents | Accepted |
| [0016](0016-hard-budgets.md) | Hard budgets for actions and model cost | Accepted |
| [0017](0017-compensations-and-rollback.md) | Compensations come from connectors; rollback per case | Accepted, extended by 0027 |
| [0018](0018-policy-versions-in-the-database.md) | Policy versions in the database; the file seeds the first | Accepted |
| [0019](0019-policy-changes-as-actions.md) | Policy changes are T3 actions with four eyes | Accepted |
| [0020](0020-track-record-and-trust-ramp.md) | Track record and trust ramp | Accepted |
| [0021](0021-tenants-as-schemas.md) | Tenants as Postgres schemas | Accepted |
| [0022](0022-people-and-agents-per-tenant.md) | People and agents per tenant | Accepted |
| [0023](0023-configuration-per-tenant.md) | Configuration per tenant | Accepted |
| [0024](0024-n8n-connector.md) | The n8n connector | Accepted |
| [0025](0025-evidence-reports.md) | Evidence reports, as HTML and PDF | Accepted |
| [0026](0026-cases-for-things-in-other-systems.md) | Cases for things in other systems | Accepted |
| [0027](0027-undo-every-step-and-link-its-commits.md) | Every step can be undone, and links the commits it made | Accepted, extends 0017 |
| [0028](0028-runtimes-and-models-per-role.md) | Agents on Claude Code, Codex CLI or Gemini CLI, chosen per role | Accepted, extends 0010, extended by 0029 |
| [0029](0029-setup-page-and-models-to-choose-from.md) | A setup page, and models to choose from | Accepted, extends 0023, 0024, 0028, extended by 0031 |
| [0030](0030-first-admin-in-the-console.md) | The first admin is created in the console with a setup code | Accepted, extends 0004 |
| [0031](0031-configuration-in-the-console.md) | Configuration in the console, over the environment | Accepted, extends 0023, 0029, extended by 0032, 0033 |
| [0032](0032-one-way-to-give-runtimes-their-keys.md) | One way to give runtimes their keys | Accepted, extends 0028, 0031 |
| [0033](0033-one-process-that-restarts-itself.md) | One process that restarts itself | Accepted, extends 0031 |
| [0034](0034-structured-configuration-and-live-reload.md) | Structured configuration API and per-tenant live reload | Accepted, extends 0023, 0029, 0031, 0033 |
| [0035](0035-in-app-policy-editor-and-solo-admin-activation.md) | In-app policy editor and solo-admin activation | Accepted, extends 0018, 0019 |
| [0036](0036-containerized-agent-sandbox.md) | Containerized agent sandbox | Accepted, extends 0010, 0028 |
| [0037](0037-structured-plans-and-plan-review.md) | Structured implementation plans and automated plan-review gate | Accepted, extends 0011, 0012 |
| [0038](0038-policy-review-and-replay.md) | Policy review and replay | Accepted |
| [0039](0039-action-revisions.md) | Action revisions | Accepted |
| [0040](0040-reviewed-merge-targets.md) | Reviewed merge targets and independent evidence | Accepted |
| [0041](0041-operational-safety.md) | Audit verification, recovery and server ownership | Accepted |
| [0042](0042-pilot-boundaries.md) | Pilot controls and release evidence | Provisional |
| [0043](0043-external-run-reports.md) | Observe external runs on a case | Accepted |
| [0044](0044-external-attempt-evidence.md) | Bind evidence to an external attempt when it is created | Accepted |
| [0045](0045-external-step-claims.md) | Reserve a workflow step once per request revision | Accepted |
| [0046](0046-case-activity.md) | Show concurrent work and release evidence together | Accepted |
| [0047](0047-workflow-recovery.md) | Reconcile attempts independently of notifications | Accepted |
| [0048](0048-guided-workflows.md) | Bind a guided workflow to one reporter and one test write | Accepted |
| [0049](0049-shared-distribution.md) | Distribute the shared server as a Windows ZIP | Accepted |
| [0050](0050-unattended-startup.md) | Separate Windows setup from unattended startup | Accepted |
| [0051](0051-offline-recovery.md) | Rehearse offline recovery against independent evidence | Accepted |
| [0052](0052-project-access.md) | Bind project access and approval votes to the work | Accepted |
| [0053](0053-data-boundary.md) | Keep sensitive content out of permanent evidence | Accepted |
| [0054](0054-effect-recovery.md) | Reconcile the original attempt and retry follow-up work separately | Accepted |
| [0055](0055-isolated-runs.md) | Pin isolated reviews and import the proposed commit | Accepted |
| [0056](0056-chat-ownership.md) | Verify the owner of each approval account | Accepted |
| [0057](0057-docker-staging.md) | Deploy one tested image to Docker staging | Accepted |
| [0058](0058-lan-pairing.md) | Start locally and pair Windows desktops on a trusted LAN | Accepted |
| [0059](0059-case-oversight.md) | Read case milestones from the audit and hold new step claims | Accepted |
| [0060](0060-poll-selection.md) | Let a scheduler look past blocked tickets | Accepted |
| [0061](0061-cooperative-worker-commands.md) | Bind operator commands to one claimed attempt | Accepted |
| [0062](0062-shared-ticket-workers.md) | Share a ticket across workers and bind retries to the original proposal | Accepted |
| [0063](0063-workflow-step-evidence.md) | Verify coverage on the selected n8n step | Accepted |
| [0064](0064-implementation-scheduler.md) | Keep n8n as the implementation scheduler | Accepted |
| [0065](0065-case-resolution.md) | Verify answered requests before closing a case | Accepted |
| [0066](0066-decision-readiness.md) | Separate queued proposals from decisions ready for a person | Accepted |

## Template

```markdown
# NNNN. Title

Status: Proposed | Accepted | Superseded by NNNN
Date: YYYY-MM-DD

## Context
What forces are at play, and why a decision is needed.

## Decision
What we do.

## Consequences
What becomes easier, what becomes harder, and what we accept.
```
