# 0032. One way to give runtimes their keys

Status: Accepted (extends 0028, 0031)
Date: 2026-12-01

## Context

Each runtime authenticated its own way: Claude Code with the login of the account the server runs as, Codex CLI with `codex login` or `OPENAI_API_KEY`, Gemini CLI only with `GEMINI_API_KEY` in the server's environment (ADR 0028, addendum). An admin had to know which, install and log in to programs on the server, and edit `.env`; the console offered every runtime the server listed, whether it could run or not. For a product people install, that is the step most likely to fail, and it failed silently, in the first run.

## Decision

- **API keys are Trimtab settings**, one per runtime: `TRIMTAB_ANTHROPIC_API_KEY`, `TRIMTAB_OPENAI_API_KEY`, `TRIMTAB_GEMINI_API_KEY`. Admins enter them on the Setup page under Agent runs, where they are stored encrypted like every secret (ADR 0031) and shown as `••••••••` once set. Each launcher hands its key to its program under the name that program reads (`ANTHROPIC_API_KEY`; `CODEX_API_KEY` and `OPENAI_API_KEY`; `GEMINI_API_KEY`), and no runtime sees another's key. The variables the programs read themselves still count, so existing installations keep working.
- **A runtime is available only if it can authenticate:** with its key, with the server account's login where the program has one (Claude Code; Codex after `codex login`, detected by its `auth.json`), or with a cloud's credentials (Bedrock or Vertex AI). Gemini CLI has no login under Trimtab, since each run has a home of its own. Only available runtimes are offered for roles; one that is installed but has no key is listed as such, and the Setup page says how each one authenticates. A run that can't authenticate is refused with what to set, instead of failing inside the program.
- **The key that encrypts secrets is created on first start** if `TRIMTAB_SECRET_KEY` is not set: `data/secret.key` (`TRIMTAB_SECRET_KEY_FILE`), readable by the server's account only, with a warning in the log to back it up apart from the database. Without it, the key fields would be locked on every fresh installation.

## Consequences

- Connecting a model provider is one field in the console and a restart; logins on the server remain possible for subscriptions (Claude, ChatGPT plans), and are shown as such.
- `TRIMTAB_RUNNER` still says which programs are installed; installing them stays a step on the server.
- Claude Code's login can't be seen from outside on every platform (the macOS keychain), so it is assumed when there is no key; a run without one fails with Claude Code's own message.
- Whoever holds both the database and `data/secret.key` can read the keys; the guide says to keep the key file out of database backups.
