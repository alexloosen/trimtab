# 0028. Agents on Claude Code, Codex CLI or Gemini CLI, chosen per role

Status: Accepted (extends 0010)
Date: 2026-11-27

## Context

Trimtab started every agent with Claude Code (ADR 0010). Teams want to choose models by task: one maker's model for implementing, another's for reviewing it (a second opinion that doesn't share the first model's blind spots), a cheaper one for triage. They also want to make that choice in the console, not by editing role files on the server.

## Decision

- **Runtimes are strategies behind the existing `AgentLauncher` port:** Claude Code (Anthropic), OpenAI's Codex CLI (`codex exec`) for ChatGPT's models, and Google's Gemini CLI. All three are coding agents that run headless, connect to Trimtab's MCP endpoint over Streamable HTTP with the run token from the environment, and work in the run's directory. Nothing else changes: the agent acts only through Trimtab's tools, under the same policy, token and time limit.
- **The server says which it has:** `TRIMTAB_RUNNER` is `off` or a comma-separated list (`claude-code,codex,gemini`); each runtime's program is `TRIMTAB_<CLAUDE|CODEX|GEMINI>_COMMAND`. Each agent process inherits only system variables and its own runtime's credentials (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`/`CODEX_HOME`, `GEMINI_API_KEY`/Vertex settings).
- **Who works on what:** a role file may name its `runtime` and `model`; Claude Code with its default model otherwise. An admin overrides this per role on the Agents page. The assignment is stored per tenant (`agent_assignments`) and audited as `agent.assigned` with what it was before. A run records the runtime and model it was requested with, and keeps them even if the assignment changes while it waits.
- **Each runtime is restricted with what it offers.** Claude Code: `--restricted`, a tool allow list, Trimtab as the only MCP server (unchanged). Codex: `--ignore-user-config` (no other MCP servers from the user's config), its sandbox (`workspace-write` for roles that write code, `read-only` otherwise, no network), approvals off except for Trimtab's own tools, which the policy decides on. Gemini CLI: a home of its own per run (`GEMINI_CLI_HOME`) outside the working directory, whose settings make Trimtab the only MCP server, the role's tools mapped to Gemini's (`Bash(git commit:*)` → `run_shell_command(git commit)`), and the token referenced as `$TRIMTAB_RUN_TOKEN`, never written into the file. The role's instructions go ahead of the task for the two runtimes that have no flag to extend their system prompt.
- **Cost budgets count every run.** Codex and Gemini report tokens, not money, and can't be given a spending limit for one run. A run records its tokens; with prices per million tokens on the assignment, Trimtab works out its cost, which counts against cost budgets like Claude Code's reported cost. If the policy has cost budgets and a role runs on such a runtime without prices, the run is refused with that reason.

## Consequences

- People can mix models in one pipeline, see on every run and in the timeline which model did what, and change the assignment without a deployment.
- The restrictions differ in kind: Claude Code allows tools per command, Codex bounds what any command can touch. A role's `allow` rules are therefore exact under Claude Code and Gemini CLI, and only a sandbox under Codex. Roles that must not run arbitrary commands in their worktree should stay on Claude Code or Gemini CLI.
- On Codex and Gemini a single run can overspend what is left of a budget; the timeout bounds it, and the next run is refused once the budget is used up.
- The launchers follow the programs' headless interfaces and are tested against stand-ins in CI. Google now steers its free tier to Antigravity CLI; Gemini CLI remains for API keys and Vertex AI. A runtime whose interface changes needs its launcher adjusted; the port keeps that to one file.

## Addendum (2026-12-01): first runs against the real programs

Codex CLI 0.172 and Gemini CLI 0.71 were run for real on Windows, through a Trimtab instance, as the role `clarifier`. What they showed, and what changed:

- **Windows:** npm installs both as `.cmd` shims, which Node can't start without a shell. The launchers now start the script a shim runs with Node, whether the shim is found on the PATH or named in `TRIMTAB_<RUNTIME>_COMMAND`.
- **Codex** asks before every MCP tool call and, with approvals off, refused Trimtab's tools. Trimtab's server is now configured with `default_tools_approval_mode = "approve"`: those calls are what Trimtab's policy rates anyway. Afterwards the agent read the case and proposed a mail, which Trimtab refused for lack of an address, as it should.
- **Gemini CLI** reads system settings only from a folder an administrator owns, and refuses untrusted folders without a terminal. A run now gets a home of its own whose user settings are Trimtab's, which also keeps out the server account's own MCP servers and extensions, and runs with `--skip-trust` and `--prompt` for headless mode. Since that home holds no login, Gemini CLI runs under Trimtab with `GEMINI_API_KEY` or Vertex AI only. With a key, runs reached Google's API and tried Trimtab's tools, and tokens were counted; none finished yet, for reasons on Google's side: `flash` was overloaded (503), `flash-lite` broke off a tool call ("malformed function call"), and the free tier allows no `pro`. Gemini CLI prints those failures on stderr after its retry logs; the launcher reports only the message.

## Addendum (2026-12-13) — Default prices for Codex

A switch to a known model should work under an existing cost budget without requiring an admin to transcribe a price sheet. Trimtab bundles a dated table of standard text rates for exact Codex model IDs from [OpenAI pricing](https://developers.openai.com/api/docs/pricing/) and the linked model pages, including [GPT-6.3 Astra](https://developers.openai.com/api/docs/models/gpt-6.3-astra). Updating the table requires checking those sources. The console and server use the same domain function, so starting a run needs no pricing service. Unknown models, aliases and runtime defaults have no assumed rate.

An assignment stores only an explicit override. A null price picks up the bundled rate at run time, including on installations configured before this change. Runtime-reported costs take precedence over estimates. A manual two-rate override charges all input at the configured input price. With published prices, Codex's cached input is a subset of its total input. We count each token once and include the rates and cached count in the completion audit event.

These figures are budget estimates. Turn totals can cover multiple requests, so they cannot reliably identify per-request long-context thresholds, cache writes or service tiers. We use standard short-context rates and leave the existing pre-run budget checks in place. External worker jobs have their own usage reporting.
