# 0029. A setup page, and models to choose from

Status: Accepted (extends 0023, 0024, 0028)
Date: 2026-12-01

## Context

Running Trimtab for a real pipeline showed three things the console didn't answer:

- **Where do approved actions go?** A tenant connected to n8n workflows (ADR 0024), mail or GitHub had no page saying so. Which system carries out `clickup.triage.reply`, at which webhook, and whether it is real or only simulated, was only in the server's files and log.
- **What is switched on?** Inbound mail, notifications, agent runs and the pipeline are set in the environment or the tenant's file (ADR 0023). People who don't read the server's log couldn't tell why, say, no notifications went out.
- **Which model?** An admin typed a model name for a role; names like `gpt-5-codex` went stale as makers released new models, and agents that connect with their own token had no record of what they run on at all.

Moving the whole configuration into the database would answer all three, but it is a larger step: secrets would have to be stored encrypted with a key the database never sees, and every connection would need to be rebuilt while the server runs. That deserves its own decision once the read-only view shows which settings people actually change.

## Decision

- **Connectors describe themselves.** `Connector.describe()` returns a name, whether it is real, and what it reaches (instance, sender, repositories, per-type routes such as an n8n webhook path), never secrets. An optional `check()` tests the connection without carrying anything out: n8n's `/healthz`, an SMTP login, and whether the GitHub token can push to each repository.
- **A setup page** (`GET /api/setup`, everyone logged in) lists each connector with its action types: what an agent sends (target and payload schema), how Trimtab undoes it, what the active policy does with it in general, and which agents the policy lets propose it. Below, each area of the configuration (outgoing and inbound mail, GitHub, n8n, agent runs, pipeline) says whether it is on, what it does now, and which settings change it. Admins test a connection with `POST /api/connectors/:id/check`; a failed connection is a result with its reason, not an error.
- **Models to choose from.** `MODEL_PRESETS` in the domain lists each runtime's common models, aliases first (`opus`, `pro`, `flash`) since they follow the maker's latest model. The console offers them in a list, plus the runtime's default and any other name the runtime takes; the server still accepts any well-formed name.
- **Every agent can record what it runs on.** Registering an agent can name its runtime and model, recorded as its assignment (`agent.assigned`) in the registration's transaction. Assignments are no longer limited to roles: for a role, Trimtab starts it with that runtime and model, which must be set up on the server; for an agent that connects with its own token, it is a record for people, and any runtime is accepted. The agents list shows what each one works with.

## Consequences

- People see in the console where every action type goes, and test connections there, instead of asking whoever runs the server.
- The configuration itself still lives in the environment and tenant files and takes effect on restart; the page says so and names the settings. Editing connections in the console is the next step, with its own decision on how secrets are stored.
- The preset list dates; a model released later can be typed until the list is updated, and aliases keep the common choice current.
- Every connector, including test stand-ins, implements `describe()`.
