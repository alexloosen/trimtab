# Trimtab

**Let AI agents do real work, without handing them the keys.**

Trimtab sits between your agents and the outside world. Agents don't send mail, push code or merge pull requests themselves: they propose actions, and Trimtab decides. A policy you write rates every action by risk. Harmless steps run on their own, risky ones wait for a person, and forbidden ones never happen. Every step lands in a tamper-evident audit log, and nearly every step can be undone.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/inbox-dark.png">
  <img alt="The Trimtab inbox: an agent's customer mail waits for a person. The card shows the agent's reason, the mail, the policy rule and version that held it back, and buttons to approve, reject or edit it first." src="docs/images/inbox-light.png">
</picture>

*An agent wants to mail a customer. The policy says a person should look first, so the mail waits in the inbox with the agent's reason and the rule that held it back. One click approves, rejects or edits it.*

## Why Trimtab

Agents are good enough to answer customers, write code and ship it. What stops most teams is not the agent but the question of control: who allowed this, can we stop it, and can we take it back? Trimtab answers those questions so the agents can do their job:

- **You set the rules, per action and per agent.** A YAML policy rates each action type from T0 (harmless) to T3 (critical) and says what each agent may do and how much. A comment on an internal ticket goes through; a mail to a customer waits for a person; an agent that isn't meant to deploy can't even propose it.
- **People decide where it matters, quickly.** Waiting actions appear in a web console with the agent's reason and the exact change, and can be edited before they are approved. Approvers can also decide by replying to a notification mail with APPROVE or REJECT.
- **Configure everything from the console, live.** Connect email (SMTP & IMAP), GitHub, n8n workflows, AI runtimes and automatic pipeline rules in the **Settings** hub with built-in connection tests. Changes validate and reload per tenant immediately — no server restart required.
- **Nothing gets out of hand.** Kill switches stop one agent, the pipeline or everything at once. Budgets cap actions and model cost. Circuit breakers notice loops and failures on their own, stop what they name and open an incident.
- **Every step can be undone.** A push, a pull request or a comment is put back as it was. A merge is answered with a revert commit, a sent mail with a retraction. Roll back a single step, everything after a wrong turn, or the whole case.
- **The record holds up.** Every proposal, decision and effect is written to a hash-chained audit log, anchored outside the database, under the policy version it was made under. Evidence reports for a period come as HTML or PDF.
- **Bring the agents you like.** Trimtab starts Claude Code, OpenAI's Codex CLI or Google's Gemini CLI, and you choose per role which runtime and model it works with. Agents you run yourself connect over MCP or REST.
- **Trust is earned, not assumed.** When people keep approving an agent's actions unchanged, Trimtab proposes letting them through. Changing the policy is itself a critical action that a second person approves.

## A tour

Agents never touch mail, GitHub or a ticket system themselves. They propose actions, and the policy decides what happens to each one:

```mermaid
flowchart LR
    agent([Agent]) -- proposes an action --> policy{Policy:<br/>risk tier,<br/>may it, budget}
    policy -- "T0/T1: runs on its own" --> connector[Connector:<br/>mail, GitHub, n8n]
    policy -- "T2/T3: waits" --> person([Person in<br/>the console])
    person -- approves --> connector
    person -- rejects --> done((stopped))
    policy -- not allowed --> done
    connector --> world[(Outside world)]
    policy -. every step .-> audit[(Audit log,<br/>hash-chained)]
    person -.-> audit
    connector -.-> audit
```

The screenshots show the console (available in light and dark mode) with the demo data from `npm run demo:seed`: customer requests to a fitness app, worked on by the agents of the reference pipeline.

**Each case groups its work into clear tabs.** Under *Actions & Undo*, internal, reversible steps such as a comment, a branch push or a draft PR ran on their own (T1). The merge waits for a person (T2), and a production deploy was rejected by one (T3).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-actions-dark.png">
  <img alt="The Actions & Undo tab of one case: ticket.comment, git.push and pr.open were executed after the policy engine allowed them as T1; pr.merge is queued as T2; deploy.production was rejected as T3 by Jane." src="docs/images/case-actions-light.png">
</picture>

**A wrong turn is taken back from one place.** Right below the actions table, the case's *Undoing* section explains what undoing each executed step will do before anyone asks. Undo one step, roll back to before a step, or roll back the whole case; each undo goes through the policy like any other action.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-undo-dark.png">
  <img alt="The Undoing section of a case, newest first: pr.open, git.push and ticket.comment, each showing what undoing does and buttons for Undo, Roll back to here, or Roll back the case." src="docs/images/case-undo-light.png">
</picture>

**The timeline shows exactly when what happened.** On the *Timeline* tab, every entry comes straight from the audit log: who proposed what, how the policy rated it, under which policy version, and each entry's hash.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-timeline-dark.png">
  <img alt="A case timeline: each proposal, policy evaluation, execution and decision in chronological order, naming the actor, risk tier, policy version and entry hash." src="docs/images/case-timeline-light.png">
</picture>

**Manage every agent and role in one place.** The unified **Agents** page brings together managed roles launched by Trimtab and external MCP/REST agents, with search and filters. Click any agent to edit its role instructions, assign its runtime and model (Claude Code, Codex CLI or Gemini CLI), inspect policy capabilities, rotate its token or review its track record.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-assignments-dark.png">
  <img alt="The unified Agents page showing managed roles and external agents with their runtime and model assignments (such as Claude Code with claude-opus-4-6 and Codex CLI with gpt-5-codex), status badges, search and filters, and an Add agent button." src="docs/images/agent-assignments-light.png">
</picture>

**Configure integrations, runtimes and pipelines without touching server files.** The **Settings** hub gives admins a setup checklist, dedicated drawers for Email (SMTP & IMAP), GitHub and n8n with dry-run connection tests, AI runtime keys and execution limits, a visual pipeline rule editor, and a searchable catalog of every action type. Changes apply live per tenant.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/settings-hub-dark.png">
  <img alt="The Settings hub overview showing live integrations, 3 ready AI runtimes, an active pipeline with 11 rules, live configuration mode, a setup checklist and connected system cards." src="docs/images/settings-hub-light.png">
</picture>

**Changing the rules is itself a critical action.** Admins can propose policy changes using guided helpers (rules, agent capabilities, budgets) or direct YAML editing with a live diff. The proposal waits as a T3 action so someone other than its author must approve it before it takes effect.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policy-change-dark.png">
  <img alt="A policy change waiting for four-eyes approval, rated T3 Critical: the colored YAML diff adds a rule allowing mail.send by clarifier to example.com addresses after ten clean approvals." src="docs/images/policy-change-light.png">
</picture>

**Nothing in the record can be changed unnoticed.** Every entry carries the hash of its predecessor, and the newest one is regularly anchored outside the database. Filter the **Audit log** by event type or actor, page through history newest first, and check the top bar of any page to see whether the chain is intact.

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

Open http://127.0.0.1:5173 and create the first admin with the setup code the server wrote to `data/setup-code.txt` (its log says so). The demo cases show what agents did and what waits for you; approve or reject something in the **Inbox** and watch it appear in the case's timeline and the audit log. Without connectors configured, approved actions are simulated and show up on the **Outbox** page, so nothing leaves your machine.

On Windows, if PowerShell refuses to run `npm` ("running scripts is disabled"), use `npm.cmd` or allow local scripts with `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

**See it with real agents.** [The end-to-end demo](docs/demo.md) takes a customer's mail all the way to a merged pull request and a reply, with agents Trimtab starts itself. It also drills an agent stuck in a loop, and shows the trust ramp and a postmortem changing the policy.

## Make it yours

Installation-wide settings (database URL, host, port, secret key) live in `.env` ([.env.example](.env.example)); everything tenant-specific can be configured directly in the console under **Settings** and **Agents** with encrypted secret storage and instant live reload — or managed as files for GitOps workflows. Step by step:

1. **Review your policy.** [`policies/default.yaml`](policies/default.yaml) is a commented starting point: which action types are how risky, what each agent may do, budgets and circuit breakers. After the first start, the active policy lives in the database and evolves through four-eyes approved proposals under **Policy** ([Policy](docs/reference.md#policy)).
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
