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
- **Nothing gets out of hand.** Kill switches stop one agent, the pipeline or everything at once. Budgets cap actions and model cost. Circuit breakers notice loops and failures on their own, stop what they name and open an incident.
- **Every step can be undone.** A push, a pull request or a comment is put back as it was. A merge is answered with a revert commit, a sent mail with a retraction. Roll back a single step, everything after a wrong turn, or the whole case.
- **The record holds up.** Every proposal, decision and effect is written to a hash-chained audit log, anchored outside the database, under the policy version it was made under. Evidence reports for a period come as HTML or PDF.
- **Bring the agents you like.** Trimtab starts Claude Code, OpenAI's Codex CLI or Google's Gemini CLI, and you choose per task which one works on it with which model. Agents you run yourself connect over MCP or REST.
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

The screenshots show the console with the demo data from `npm run demo:seed`: customer requests to a fitness app, worked on by the agents of the reference pipeline.

**Each case shows what its agents did and who decided.** Internal, reversible steps such as a comment or a push to the agent's own branch ran on their own (T1). The merge waits for a person (T2), and a production deploy was rejected by one (T3).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-actions-dark.png">
  <img alt="The actions of one case in a table: ticket.comment, git.push and pr.open were executed after the policy engine allowed them as T1; pr.merge is queued as T2; deploy.production was rejected as T3 by Jane." src="docs/images/case-actions-light.png">
</picture>

**The timeline shows exactly when what happened.** It comes straight from the audit log: who proposed what, how the policy rated it, under which policy version. A push lists the commits it brought, each linked to GitHub, and each agent run names the runtime and model it ran on.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-timeline-dark.png">
  <img alt="A case timeline: the implementer proposed git.push, the policy engine rated it T1 and allowed it with its reason, and the executor pushed it; below that entry, the two commits it pushed with their SHA, message, author and time. Then pr.open, and the pipeline asking the reviewer to work on the case with Gemini CLI and gemini-2.5-pro. Each entry names the policy version and its hash." src="docs/images/case-timeline-light.png">
</picture>

**A wrong turn is taken back from one place.** The case's Undoing section says for each step what undoing it does, before anyone asks. Undo one step, roll back to before a step, or roll back the whole case; each undo goes through the policy like any other action.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/case-undo-dark.png">
  <img alt="The Undoing section of a case, newest first: pr.merge, pr.open, git.push and ticket.comment, each with what undoing does, such as pushing a commit to the base branch that reverts the merge, marked as a counter-action, and buttons Undo and Roll back to here. Under git.push and pr.merge the commits they made, with SHA, message, author and time." src="docs/images/case-undo-light.png">
</picture>

**You decide who works on what.** Each task of the pipeline is a role, and an admin picks the runtime and model for it: Claude for implementing, a ChatGPT model for planning, Gemini for a second opinion in review.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/agent-assignments-dark.png">
  <img alt="The Agents page, section Who works on what: each role with the runtime and model it works with. The implementer works with Claude Code and opus, the planner with Codex CLI and gpt-5-codex at set prices per million tokens, the reviewer with Gemini CLI and gemini-2.5-pro; each shows who set it and when." src="docs/images/agent-assignments-light.png">
</picture>

**Changing the rules is itself a critical action.** A new policy version waits with its diff, and someone other than its author must approve it. Here an admin proposes letting the clarifier send its follow-up questions without waiting, after people approved them unchanged ten times in a row.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/policy-change-dark.png">
  <img alt="A policy change in the inbox, rated T3 Critical: the diff adds a rule that allows mail.send by the clarifier to example.com addresses. Only another person can approve it." src="docs/images/policy-change-light.png">
</picture>

**Nothing in the record can be changed unnoticed.** Every entry carries the hash of its predecessor, and the newest one is regularly anchored outside the database. The top bar of every page shows whether the chain is intact.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/audit-log-dark.png">
  <img alt="The audit log page: a green banner says the chain is intact and matches the anchors kept outside the database. Below, a table of entries with actor, event, subject, policy version and hash." src="docs/images/audit-log-light.png">
</picture>

The console also has kill switches in its top bar, incidents with postmortems, each agent's track record and the evidence reports.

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

Everything is configured through environment variables or a `.env` file; [.env.example](.env.example) lists every setting. Step by step:

1. **Write your policy.** [`policies/default.yaml`](policies/default.yaml) is a commented starting point: which action types are how risky, what each agent may do, budgets and circuit breakers. `npm run trimtab -- policy check` validates it. After the first start the policy lives in the database and changes through approved policy changes ([Policy](docs/reference.md#policy)).
2. **Add people.** Admins add users in the console under **Users**, as auditors, approvers or admins ([People and roles](docs/reference.md#people-and-roles)).
3. **Connect your agents.** Register an agent under **Agents** (or `npm run trimtab -- agent add <id>`) and give it the token, shown once. It connects to `http://127.0.0.1:4100/mcp` and gets one tool per action type. [docs/agents/claude-code.md](docs/agents/claude-code.md) walks through it, including how to keep an agent from going around Trimtab. Integrations without MCP use the REST API ([Agents](docs/reference.md#agents)).
4. **Turn on real effects.** Mail over SMTP and IMAP (`TRIMTAB_SMTP_*`, `TRIMTAB_IMAP_*`), GitHub pushes and pull requests (`TRIMTAB_GITHUB_TOKEN`, `TRIMTAB_GITHUB_REPOS`). An action type without a connector stays simulated, so you can turn things on one at a time ([Execution](docs/reference.md#execution)).
5. **Let Trimtab run the agents (optional).** With `TRIMTAB_RUNNER=claude-code,codex,gemini` (whichever you have installed), Trimtab starts agents on cases itself, each with a token for that run only, and a [pipeline](pipelines/customer-request.yaml) decides who acts next ([Agent runs](docs/reference.md#agent-runs), [Pipelines](docs/reference.md#pipelines)).
6. **Approve by mail (optional).** With a mailbox configured, approvers get a notification for every waiting action and decide by replying ([Approving by email reply](docs/reference.md#approving-by-email-reply)).

Already have an automation? [An existing n8n pipeline](docs/pipeline.md) comes under governance without being rebuilt: it proposes instead of acting, and Trimtab calls its webhooks once an action is approved. One installation can also serve several teams or organizations, each with its own agents, people, policy and audit log ([Tenants](docs/reference.md#tenants)).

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
