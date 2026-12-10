# Trimtab

**A control plane for companies working with autonomous AI agents.**

Autonomous AI agents doing real work inside a company is a brand-new operational reality — one that software teams have never had to manage before. **Trimtab** is an experiment and a concrete proposal for how software development and day-to-day operations could work in that future: how agents are configured, what they are allowed to touch, and how teams can make the switch safely without losing control.

Trimtab itself is **not an AI agent**. It is deterministic governance and orchestration software that sits between your AI agents and your real systems (email, GitHub, ticket boards, webhooks). Agents never hold direct credentials to act on the outside world. Instead, they submit structured action proposals to Trimtab, which evaluates every request against plain YAML rules you write: low-risk steps run automatically, risky steps wait for a person to approve or edit, and forbidden ones are blocked. Every step lands in a tamper-evident audit log, and almost every step can be undone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/inbox-dark.png">
  <img alt="The Trimtab Decision Inbox: a split-pane triage workspace showing queued actions on the left and the selected mail.send card on the right with the agent's reason, email draft, policy version, and keyboard-shortcut buttons to approve (A), reject (R) or edit first (E)." src="docs/images/inbox-light.png">
</picture>

*An agent wants to mail a customer. Your YAML policy marks external mail as requiring human review, so it waits in the keyboard-first **Decision Inbox** with the agent's reason and the exact rule that held it back. One keystroke approves, rejects or edits it before anything is sent.*

## Why Trimtab

Modern AI agents are already capable of answering customers, writing code and shipping pull requests. What holds most companies back isn't agent capability — it's operational control: *who allowed this, how do we stop a runaway loop, and how do we undo a mistake?* Trimtab is built to answer those questions deterministically so teams can put agents to work with confidence:

- **Deterministic, evidence-aware rules.** A versioned YAML policy rates each action type from `T0` (read-only) to `T3` (critical), defines per-agent capabilities and budgets, and can match on touched file paths (`docs/**` vs. `packages/db/migrations/**`) and verified proof (`checksPassed: true`, `reviewerApproved: true`). No LLM is in the loop for policy enforcement.
- **Work without leaving Trimtab.** Open cases directly or from synced GitHub issues, watch running agents live over SSE, post steering notes, review PR diffs and CI checks in-console, enforce a mandatory automated PR review gate before human merge, and triage queued decisions from a split-pane keyboard-first **Decision Inbox** (`j`/`k`, `a`, `r`, `e`, `o`).
- **Approve where your team already works.** Decide `T2` actions in the console, by replying `APPROVE` or `REJECT` to notification emails, or directly from **Slack** Block Kit cards and **Microsoft Teams** Adaptive Cards with HMAC-verified callbacks and user mapping. Critical `T3` actions always link into the console for four-eyes review.
- **Sandboxed execution & shared context.** Run coding and review agents inside ephemeral, non-privileged Docker containers (worktree-only mount, read-only rootfs, CPU/memory/PID bounds, secret-free MCP gateway) with versioned **Project Context Packs** (`AGENTS.md`, coding rules) injected automatically and recorded in the audit log.
- **Deterministic secret & PII guardrails.** Built-in scanners inspect outbound actions (`mail.send`, PRs, issues, n8n webhooks) for leaked API keys, tokens, private keys, JWTs and checksum-validated PII (Luhn credit cards, IBANs, SSNs, custom regexes). Detected secrets are denied and redacted before anything reaches Postgres or the audit log; PII escalates to `T3`.
- **Safe onboarding with Shadow Mode & replay simulation.** Turn on observe-only **Shadow Mode** to measure what Trimtab would have queued, denied or tripped without blocking live traffic, and dry-run any draft YAML policy against up to 500 recent historical actions before proposing a change.
- **Hard guardrails & full undo.** Kill switches stop one agent, the pipeline or everything immediately. Action and USD cost budgets cap volume and spend; circuit breakers catch loops or repeated failures. Almost every executed step can be undone individually, rolled back to a point in time, or rolled back across an entire case.
- **Self-improving roles & earned trust.** Recurring human amendments and rejections per role surface concrete, reviewable Markdown diffs (`## Learned guidelines`) for `agents/roles/<id>.md` with linked example cases — applied only on admin approval. Clean approval streaks earn progressive autonomy through the trust ramp.
- **An audit trail that holds up.** Every proposal, policy rating, verification artifact, human decision and external effect is written to an append-only, hash-chained audit log anchored outside the database, with exportable HTML and PDF evidence reports.
- **Bring the agents and models you prefer.** Launch Claude Code, OpenAI's Codex CLI or Google's Gemini CLI on demand — assigning different models per role — while external agents connect over MCP or REST.

## A tour

Agents never hold direct access to mail, GitHub or a ticket system. They submit structured action proposals, and Trimtab's deterministic policy engine and payload guardrails evaluate each one against your rules:

```mermaid
flowchart LR
    agent([AI Agent]) -- proposes an action --> policy{YAML Policy &amp;<br/>Payload Guardrails:<br/>risk tier, paths, evidence}
    policy -- "T0/T1: auto-approved" --> connector[Connector:<br/>mail, GitHub, n8n]
    policy -- "T2/T3: held for review" --> person([Human in console,<br/>email, Slack or Teams])
    person -- approves --> connector
    person -- rejects --> done((stopped))
    policy -- denied --> done
    connector --> world[(Outside world)]
    policy -. every step .-> audit[(Audit log,<br/>hash-chained)]
    person -.-> audit
    connector -.-> audit
```

The screenshots below show the console (available in light and dark mode) populated with demo data from `npm run demo:seed`: customer feature requests for a fitness app worked on by agents in the reference pipeline.

**Start from the Operational Cockpit.** The home view surfaces everything needing attention right now: waiting decisions and `T3` blockers, active agent runs, 24-hour spend against daily budgets, 30-day first-pass approval rate, and recent cases — with a quick button to open a new task directly in Trimtab.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/cockpit-dark.png">
  <img alt="The Operational Cockpit showing KPI cards for waiting decisions, active agent runs, 24h spend, and 30-day first-pass approval rate, alongside waiting decisions and recent cases." src="docs/images/cockpit-light.png">
</picture>

**Review evidence, links and pull requests without leaving a case.** Every case carries a persistent traceability bar linking its external ticket (ClickUp, GitHub Issue, Jira), repository, branch (`tree` and `compare`), pull request and commits. Structured verification artifacts — lint, typecheck, test results, diff stats and preview URLs reported from the sandbox — appear directly inside the unified `pr.merge` review card.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-overview-dark.png">
  <img alt="Case Overview for Dark mode for the app: the traceability bar links ClickUp FIT-42, repository, branch, PR #17 and commit 3f9d1c2; the queued pr.merge card embeds green sandbox verification checks (lint, typecheck, test), diff stats (+148 -22) and a preview URL." src="docs/images/case-overview-light.png">
</picture>

**Each case groups its work into clear tabs.** Under *Actions & Undo*, internal, reversible steps such as a comment, a branch push or a draft PR ran automatically (`T1`). The merge waits for a person (`T2`), and a production deploy was rejected (`T3`).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-actions-dark.png">
  <img alt="The Actions & Undo tab of one case: ticket.comment, git.push and pr.open were executed after the policy engine allowed them as T1; pr.merge is queued as T2; deploy.production was rejected as T3 by Jane." src="docs/images/case-actions-light.png">
</picture>

**A wrong turn can be taken back from one place.** Directly below the actions table, the case's *Undoing* section explains what reversing each executed step will do before anyone clicks. Undo one step, roll back to before a step, or roll back the whole case — each undo goes through the policy just like any other action.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-undo-dark.png">
  <img alt="The Undoing section of a case, newest first: pr.open, git.push and ticket.comment, each showing what undoing does and buttons for Undo, Roll back to here, or Roll back the case." src="docs/images/case-undo-light.png">
</picture>

**The timeline shows exactly when what happened.** On the *Timeline* tab, every entry comes straight from the audit log: who proposed what, how the policy rated it, under which policy version, and each entry's cryptographic hash.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-timeline-dark.png">
  <img alt="A case timeline: each proposal, policy evaluation, execution and decision in chronological order, naming the actor, risk tier, policy version and entry hash." src="docs/images/case-timeline-light.png">
</picture>

**Edit policies visually and simulate impact before activating.** The in-app **Policy Editor** manages per-agent capabilities, reorderable path- and evidence-aware rules, budgets, circuit breakers, trust ramp and payload guardrails with bidirectional YAML sync and 1-click version rollback. Run the **Dry-run replay simulator** against recent historical actions to see every decision that would become stricter or looser before proposing a change.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policy-editor-dark.png">
  <img alt="The in-app Policy Editor with the Dry-run replay simulator showing 12 replayed historical actions (11 unchanged, 1 stricter, 1 newly queued) and a table detailing the affected ticket.comment action before activation or T3 proposal." src="docs/images/policy-editor-light.png">
</picture>

**Changing the rules is itself a critical action.** In multi-admin teams, policy proposals wait as a `T3` action with a colored YAML diff so someone other than the author must approve them before they take effect (solo-admin setups can activate directly with an audited reason).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policy-change-dark.png">
  <img alt="A policy change waiting for four-eyes approval, rated T3 Critical: the colored YAML diff adds a rule allowing mail.send by clarifier to example.com addresses after ten clean approvals." src="docs/images/policy-change-light.png">
</picture>

**Agents learn from human corrections — under approval.** On each agent's page, Trimtab groups recurring human amendments and rejections per action type, links the example cases as evidence, and drafts a concrete `## Learned guidelines` diff for that role's instructions. Admins review the diff and approve or reject it, with every update live-reloaded and audited.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/role-improvements-dark.png">
  <img alt="Agent detail page showing Track record and Learning & role improvements: 2 recurring corrections on mail.send linked to TT-1 and TT-4, and a pending role improvement proposal with a colored diff adding Learned guidelines and Approve & apply / Reject buttons." src="docs/images/role-improvements-light.png">
</picture>

**Manage every agent and role in one place.** The **Agents** page brings together managed roles launched by Trimtab and external MCP/REST agents, with search and status filters. Open any agent to edit its role instructions, assign its runtime and model (Claude Code, Codex CLI or Gemini CLI), inspect its policy capabilities, rotate its token or review its track record.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-assignments-dark.png">
  <img alt="The Agents page showing managed roles and external agents with their runtime and model assignments, status badges, search and filters, and an Add agent button." src="docs/images/agent-assignments-light.png">
</picture>

**Configure integrations, runtimes, context packs and pipelines live.** The **Settings** hub provides a setup checklist, dedicated configuration drawers for Email (SMTP & IMAP), GitHub (including optional Issue sync) and n8n with dry-run connection tests, AI runtime keys and container sandbox defaults, shared versioned **Context Packs**, a visual pipeline rule editor, and a searchable catalog of every action type. Changes apply live per tenant.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-hub-dark.png">
  <img alt="The Settings hub overview showing live integrations, ready AI runtimes, an active pipeline, live configuration mode, a setup checklist and connected system cards." src="docs/images/settings-hub-light.png">
</picture>

**Nothing in the record can be altered unnoticed.** Every entry carries the hash of its predecessor, and the newest entry is regularly anchored outside the database. Filter the **Audit log** by event type or actor, page through history newest first, and check the top bar of any page to see whether the chain is intact.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/audit-log-dark.png">
  <img alt="The audit log page: a green banner confirms the chain is intact and matches external anchors, followed by event-type and actor filters and a table of hash-chained entries." src="docs/images/audit-log-light.png">
</picture>

The console also includes kill switches in its top bar, incidents with containment and postmortems, live SSE output streaming for active runs, Shadow Mode impact reports, Slack/Teams user identity mapping under **Account** / **Users**, and downloadable HTML/PDF evidence reports.

## Try it

You need Node.js 24 or later and Docker (for Postgres and a local test mail server). TypeScript runs directly on Node; there is no build step for development.

```powershell
npm install
npm run services:up      # Postgres on :5432 and a local test mail server (GreenMail)
npm run db:migrate
npm run demo:seed        # demo agents and three cases from the reference pipeline
npm run dev              # API on :4100, console on http://127.0.0.1:5173
```

Open http://127.0.0.1:5173 and create the first admin with the setup code the server wrote to `data/setup-code.txt` (printed in the server log). The demo cases show what agents did and what waits for you; approve or reject something in the **Decision Inbox** and watch it appear in the case's timeline and the audit log. Without connectors configured, approved actions are simulated and show up on the **Outbox** page, so nothing leaves your machine.

On Windows, if PowerShell refuses to run `npm` ("running scripts is disabled"), use `npm.cmd` or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

**See it with real agents.** [The end-to-end demo](docs/demo.md) takes a customer's mail all the way to a merged pull request and a reply, with agents Trimtab launches itself. It also drills an agent stuck in a loop, and shows the trust ramp and a postmortem updating the policy.

## Make it yours

Installation-wide settings (database URL, host, port, secret key, Docker binary) live in `.env` ([.env.example](.env.example)); everything tenant-specific can be configured directly in the console under **Settings** and **Agents** with encrypted secret storage and instant live reload — or managed as files for GitOps workflows. Step by step:

1. **Review your policy & guardrails.** [`policies/default.yaml`](policies/default.yaml) is a commented starting point: risk tiers, per-agent capabilities, path- and evidence-aware rules, budgets, circuit breakers, trust ramp and secret/PII payload guardrails. After the first start, the active policy lives in the database and evolves through the **Policy Editor** and replay simulator ([Policy](docs/reference.md#policy)).
2. **Add people & chat identities.** Admins add users under **Users** as auditors, approvers or admins, and optionally link each person's email, Slack user ID or Microsoft Teams user ID ([People and roles](docs/reference.md#people-and-roles)).
3. **Connect real systems.** Open **Settings → Integrations** to configure Email (SMTP & IMAP), GitHub repositories (plus optional GitHub Issues sync) and n8n webhooks, and test each connection before saving. Any action type without a live connector stays simulated in the Outbox, so you can enable real effects one system at a time ([Execution](docs/reference.md#execution)).
4. **Enable AI runtimes, container sandboxes & context packs (optional).** Under **Settings → AI Runtimes**, enable Claude Code, Codex CLI or Gemini CLI with an API key (or server login), configure Docker container sandboxes (`docker/agent-sandbox.Dockerfile`) and execution limits, publish shared **Context Packs** (`AGENTS.md`, architecture rules), and configure automatic event-to-agent rules under **Settings → Pipeline** ([Agent runs](docs/reference.md#agent-runs), [Pipelines](docs/reference.md#pipelines)).
5. **Create managed roles or connect external agents.** Click **+ Add agent** on the **Agents** page to define a managed role (tools, workspace, sandbox mode, instructions and runtime/model) or register an external agent and copy its one-time Bearer token for `http://127.0.0.1:4100/mcp` or the REST API. [docs/agents/claude-code.md](docs/agents/claude-code.md) walks through MCP setup ([Agents](docs/reference.md#agents)).
6. **Approve by email, Slack or Teams (optional).** Connect SMTP/IMAP for email-reply approvals or configure `TRIMTAB_SLACK_*` / `TRIMTAB_TEAMS_*` webhooks and signing secrets for interactive `T2` chat cards. To onboard an existing workflow safely first, enable `TRIMTAB_SHADOW_MODE=on` and review the impact report under **Policy** before enforcing.

Already have an automation? [An existing n8n pipeline](docs/pipeline.md) comes under governance without being rebuilt: it proposes instead of acting, and Trimtab calls its webhooks once an action is approved. One installation can also serve several teams or organizations, each with its own agents, people, policy, live settings and audit log ([Tenants](docs/reference.md#tenants)).

For an installation people rely on (a service, HTTPS, backups, updates), follow [Installing Trimtab on a server](docs/installation.md).

## Learn more

- [Reference](docs/reference.md): every command, setting and API route, and how each part works in detail
- [Concepts](docs/concepts.md): principles, risk tiers, the reference pipeline
- [Architecture](docs/architecture.md): building blocks, tech stack, code layout
- [Decisions](docs/decisions/README.md): why Trimtab is built the way it is
- [Roadmap](docs/roadmap.md): what is done and what comes next
- [Contributing](AGENTS.md): code quality, testing and governance rules for humans and AI agents

| Command | Purpose |
|---|---|
| `npm run build` then `npm start` | Run Trimtab: one process serves the API and the console at http://127.0.0.1:4100, migrates the database on start, live-reloads tenant settings, and restarts on demand under **Settings → System** |
| `npm run dev` | For working on Trimtab: API server and console with hot reload, the console on http://127.0.0.1:5173. Not next to an installed service, which already has port 4100 |
| `npm run check` | Lint, typecheck and all tests (the tests need Postgres running; they use `DATABASE_URL_TEST` from `.env`, a database whose name ends in `_test`) |
| `npm run trimtab -- --help` | The command line for agents, people, kill switches, policy, audit log and tenants ([all commands](docs/reference.md#command-line)) |
