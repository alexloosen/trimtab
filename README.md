# Trimtab

**A control plane for companies working with autonomous AI agents.**

Autonomous AI agents doing real work inside a company is a brand-new operational reality — one that software teams have never had to manage before. **Trimtab** is an experiment and a concrete proposal for how software development and day-to-day operations could work in that future: how agents are configured, what they are allowed to touch, and how teams can make the switch safely without losing control.

Trimtab itself is **not an AI agent**. It is deterministic governance and orchestration software that sits between your AI agents and your real systems (email, GitHub, ticket boards, webhooks). Agents never hold direct credentials to act on the outside world. Instead, they submit structured action proposals to Trimtab, which evaluates every request against plain YAML rules you write: low-risk steps run automatically, risky steps wait for a person to approve or edit, and forbidden ones are blocked. Every step lands in a tamper-evident audit log, and almost every step can be undone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/inbox-dark.png">
  <img alt="The Trimtab inbox: an agent's customer mail waits for a person. The card shows the agent's reason, the mail, the policy rule and version that held it back, and buttons to approve, reject or edit it first." src="docs/images/inbox-light.png">
</picture>

*An agent wants to mail a customer. Your YAML policy marks external mail as requiring human review, so it waits in the inbox with the agent's reason and the exact rule that held it back. One click approves, rejects or edits it before anything is sent.*

## Why Trimtab

Modern AI agents are already capable of answering customers, writing code and shipping pull requests. What holds most companies back isn't agent capability — it's operational control: *who allowed this, how do we stop a runaway loop, and how do we undo a mistake?* Trimtab is built to answer those questions deterministically so teams can put agents to work with confidence:

- **Deterministic rules, written by you.** A versioned YAML policy rates each action type from `T0` (read-only) to `T3` (critical) and defines what each agent is allowed to propose and how often. Internal ticket comments can run automatically; customer emails wait for a person; an agent that shouldn't deploy can't even propose a deployment. No LLM is in the loop for policy enforcement.
- **Fast human review where it matters.** Held actions appear in a clean web console with the agent's rationale and exact payload, and can be amended before approval. Approvers can also decide from their inbox by replying `APPROVE` or `REJECT` to a notification email.
- **Configure everything from the console, live.** Connect email (SMTP & IMAP), GitHub, n8n workflows, AI runtimes and automatic pipeline rules in the **Settings** hub with built-in dry-run connection tests. Changes validate and reload per tenant immediately — no server restart required.
- **Hard guardrails against runaway behavior.** Kill switches stop a single agent, the pipeline or the entire system immediately. Action and USD cost budgets cap volume and spend. Circuit breakers automatically detect loops or repeated failures, pause the affected scope and open an incident.
- **Almost every step can be undone.** A branch push, pull request or ticket comment can be reversed cleanly; a merge is answered with a revert commit, a sent email with a retraction. Roll back a single action, everything after a wrong turn, or an entire case.
- **An audit trail that holds up.** Every proposal, policy rating, human decision and external effect is written to an append-only, hash-chained audit log anchored outside the database, recording the exact policy version in force. Exportable HTML and PDF evidence reports cover any time period.
- **Bring the agents and models you prefer.** Trimtab can launch Claude Code, OpenAI's Codex CLI or Google's Gemini CLI on demand — letting you assign different models per role — while external agents you run yourself connect over MCP or REST.
- **Trust is earned by track record, not guesswork.** Once people approve an agent's actions of a given type unchanged *N* times in a row, Trimtab drafts a policy update to let them through automatically. Policy changes themselves are critical (`T3`) actions that require a second person's approval.

## A tour

Agents never hold direct access to mail, GitHub or a ticket system. They submit structured action proposals, and Trimtab's deterministic policy engine evaluates each one against your rules:

```mermaid
flowchart LR
    agent([AI Agent]) -- proposes an action --> policy{YAML Policy:<br/>risk tier, capabilities,<br/>budgets}
    policy -- "T0/T1: auto-approved" --> connector[Connector:<br/>mail, GitHub, n8n]
    policy -- "T2/T3: held for review" --> person([Human in<br/>the console])
    person -- approves --> connector
    person -- rejects --> done((stopped))
    policy -- denied --> done
    connector --> world[(Outside world)]
    policy -. every step .-> audit[(Audit log,<br/>hash-chained)]
    person -.-> audit
    connector -.-> audit
```

The screenshots below show the console (available in light and dark mode) populated with demo data from `npm run demo:seed`: customer feature requests for a fitness app worked on by agents in the reference pipeline.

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

**Manage every agent and role in one place.** The **Agents** page brings together managed roles launched by Trimtab and external MCP/REST agents, with search and status filters. Open any agent to edit its role instructions, assign its runtime and model (Claude Code, Codex CLI or Gemini CLI), inspect its policy capabilities, rotate its token or review its track record.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-assignments-dark.png">
  <img alt="The Agents page showing managed roles and external agents with their runtime and model assignments (such as Claude Code with claude-opus-4-6 and Codex CLI with gpt-5-codex), status badges, search and filters, and an Add agent button." src="docs/images/agent-assignments-light.png">
</picture>

**Configure integrations, runtimes and pipelines without editing server files.** The **Settings** hub provides a setup checklist, dedicated configuration drawers for Email (SMTP & IMAP), GitHub and n8n with dry-run connection tests, AI runtime keys and execution limits, a visual pipeline rule editor, and a searchable catalog of every action type. Changes apply live per tenant.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-hub-dark.png">
  <img alt="The Settings hub overview showing live integrations, 3 ready AI runtimes, an active pipeline with 11 rules, live configuration mode, a setup checklist and connected system cards." src="docs/images/settings-hub-light.png">
</picture>

**Changing the rules is itself a critical action.** Admins can propose policy changes using guided helpers (rules, agent capabilities, budgets) or direct YAML editing with a live diff. The proposal waits as a `T3` action so someone other than its author must approve it before it takes effect.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policy-change-dark.png">
  <img alt="A policy change waiting for four-eyes approval, rated T3 Critical: the colored YAML diff adds a rule allowing mail.send by clarifier to example.com addresses after ten clean approvals." src="docs/images/policy-change-light.png">
</picture>

**Nothing in the record can be altered unnoticed.** Every entry carries the hash of its predecessor, and the newest entry is regularly anchored outside the database. Filter the **Audit log** by event type or actor, page through history newest first, and check the top bar of any page to see whether the chain is intact.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/audit-log-dark.png">
  <img alt="The audit log page: a green banner confirms the chain is intact and matches external anchors, followed by event-type and actor filters and a table of hash-chained entries." src="docs/images/audit-log-light.png">
</picture>

The console also includes kill switches in its top bar, incidents with containment and postmortems, per-agent track records and trust ramps, and downloadable HTML/PDF evidence reports.

## Try it

You need Node.js 24 or later and Docker (for Postgres and a local test mail server). TypeScript runs directly on Node; there is no build step for development.

```powershell
npm install
npm run services:up      # Postgres on :5432 and a local test mail server (GreenMail)
npm run db:migrate
npm run demo:seed        # demo agents and three cases from the reference pipeline
npm run dev              # API on :4100, console on http://127.0.0.1:5173
```

Open http://127.0.0.1:5173 and create the first admin with the setup code the server wrote to `data/setup-code.txt` (printed in the server log). The demo cases show what agents did and what waits for you; approve or reject something in the **Inbox** and watch it appear in the case's timeline and the audit log. Without connectors configured, approved actions are simulated and show up on the **Outbox** page, so nothing leaves your machine.

On Windows, if PowerShell refuses to run `npm` ("running scripts is disabled"), use `npm.cmd` or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

**See it with real agents.** [The end-to-end demo](docs/demo.md) takes a customer's mail all the way to a merged pull request and a reply, with agents Trimtab launches itself. It also drills an agent stuck in a loop, and shows the trust ramp and a postmortem updating the policy.

## Make it yours

Installation-wide settings (database URL, host, port, secret key) live in `.env` ([.env.example](.env.example)); everything tenant-specific can be configured directly in the console under **Settings** and **Agents** with encrypted secret storage and instant live reload — or managed as files for GitOps workflows. Step by step:

1. **Review your policy.** [`policies/default.yaml`](policies/default.yaml) is a commented starting point: which action types carry which risk tier, what each agent may propose, budgets and circuit breakers. After the first start, the active policy lives in the database and evolves through four-eyes approved proposals under **Policy** ([Policy](docs/reference.md#policy)).
2. **Add people.** Admins add users under **Users** as auditors, approvers or admins ([People and roles](docs/reference.md#people-and-roles)).
3. **Connect real systems.** Open **Settings → Integrations** to configure Email (SMTP & IMAP), GitHub repositories and n8n webhooks, and test each connection before saving. Any action type without a live connector stays simulated in the Outbox, so you can enable real effects one system at a time ([Execution](docs/reference.md#execution)).
4. **Enable AI runtimes & pipelines (optional).** Under **Settings → AI Runtimes**, enable Claude Code, Codex CLI or Gemini CLI with an API key (or server login) and set concurrency, timeout and USD limits. Then open **Settings → Pipeline** to turn on and edit automatic event-to-agent rules ([Agent runs](docs/reference.md#agent-runs), [Pipelines](docs/reference.md#pipelines)).
5. **Create managed roles or connect external agents.** Click **+ Add agent** on the **Agents** page to define a managed role (tools, workspace, instructions and runtime/model) or register an external agent and copy its one-time Bearer token for `http://127.0.0.1:4100/mcp` or the REST API. [docs/agents/claude-code.md](docs/agents/claude-code.md) walks through MCP setup ([Agents](docs/reference.md#agents)).
6. **Approve by mail (optional).** Once SMTP and IMAP are connected under **Settings → Integrations**, approvers receive notifications for waiting actions and can reply `APPROVE` or `REJECT` ([Approving by email reply](docs/reference.md#approving-by-email-reply)).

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
