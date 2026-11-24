# Connecting Claude Code as a Trimtab agent

Claude Code (or any MCP client, including the Claude Agent SDK) connects to Trimtab's MCP endpoint and gets one tool per action type in the catalog, plus `open_case`, `action_status`, `case_actions`, `case_messages` and `case_pull_requests`. Every tool call becomes an action that the policy rates; anything that needs a human waits in the console's inbox. See [ADR 0005](../decisions/0005-mcp-over-streamable-http.md).

This guide is for agents you run yourself, with a registered token. Trimtab can also start Claude Code on a case itself, with a token for that run only; see "Agent runs" in the [README](../../README.md#agent-runs).

## 1. Register the agent

An admin registers the agent in the console under **Agents → Register an agent**, or with the CLI:

```powershell
npm run trimtab -- agent add clarifier --description "Asks customers follow-up questions"
```

Copy the token (`tt_…`); it is shown once. Store it in an environment variable of the account that runs the agent, never in a file in a repository:

```powershell
[Environment]::SetEnvironmentVariable('TRIMTAB_AGENT_TOKEN', 'tt_…', 'User')
```

Open a new terminal afterwards so the variable is set.

## 2. Add Trimtab as an MCP server

In the working directory of the agent, create `.mcp.json`. Claude Code expands `${…}` from the environment, so the token stays out of the file:

```json
{
  "mcpServers": {
    "trimtab": {
      "type": "http",
      "url": "http://127.0.0.1:4100/mcp",
      "headers": { "Authorization": "Bearer ${TRIMTAB_AGENT_TOKEN}" }
    }
  }
}
```

Check the connection:

```powershell
claude mcp list
```

`trimtab` should show as connected. If `TRIMTAB_AGENT_TOKEN` isn't set in that terminal, Claude Code keeps the literal `${TRIMTAB_AGENT_TOKEN}`, `claude mcp list` warns about the missing variable, and Trimtab answers `401`. Inside Claude Code, `/mcp` shows the server with its number of tools. The tools are named after the action types (`mail_send`, `ticket_create`, …), and each tool's description says what the current policy does with it, e.g. "Policy: T2, waits for a human to approve it".

## 3. Keep the agent inside the gateway

Trimtab only governs what goes through it. An agent that can also run shell commands or fetch URLs can bypass it. For a role like `clarifier`, which only talks to customers and tickets, allow the Trimtab tools and deny everything with an external effect, in `.claude/settings.json` next to `.mcp.json`:

```json
{
  "permissions": {
    "allow": ["mcp__trimtab__*"],
    "deny": ["Bash", "WebFetch", "WebSearch", "Edit", "Write", "NotebookEdit"]
  }
}
```

Roles that write code (e.g. `implementer`) need `Edit` and `Write` in their own isolated worktree, but still no network and no credentials; their pushes and pull requests go through Trimtab's `git_push` and `pr_open` tools.

Claude Code only applies a project's `.claude/settings.json` once the folder is trusted (run `claude` there interactively once and accept the trust dialog). Until then it warns "Ignoring … permissions.allow entry" and you need the same rules on the command line, which is also the safer choice for unattended runs (next section).

## Running the agent unattended

For a scheduled or scripted agent, run Claude Code headless with the configuration and the permissions on the command line:

```powershell
Get-Content prompt.txt -Raw | claude -p --mcp-config .mcp.json --strict-mcp-config --output-format json `
  --allowedTools "mcp__trimtab__*" `
  --disallowedTools Bash PowerShell WebFetch WebSearch Edit Write NotebookEdit
```

- `--strict-mcp-config` ignores every other MCP server the account has configured, so the agent sees only Trimtab.
- Pipe the prompt in through standard input: Windows PowerShell 5.1 mangles command-line arguments that contain double quotes (a prompt with a quoted customer message arrives cut off).
- The JSON output contains `session_id`; `claude -p --resume <session_id>` continues the same conversation later, e.g. to let the agent check on actions that waited for approval.

## 4. Give it work

A prompt for the clarifier role, for example:

> You are the clarifier agent of the fitness app's support pipeline. A customer wrote: "Can I export my workouts?" Open a case for it, then ask the customer by mail which period and which data the export should contain. Use only the Trimtab tools. When a tool says an action waits for approval, don't repeat it; check it later with action_status.

What happens:

1. `open_case` creates the case (recorded with the agent as actor).
2. `mail_send` is rated T2 and waits in the console's **Inbox**. The tool result tells the agent so.
3. An approver approves it in the console. The executor carries it out; the mail appears in **Outbox**.
4. `action_status` now reports it executed, with the result.

Actions the policy allows on its own (e.g. `ticket_create`) are executed right away; the tool result already contains the outcome.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `401 Invalid agent token` | The token is wrong, was rotated, or the variable isn't set in this terminal. |
| `403 Agent … is paused` | An admin paused the agent in the console. |
| A tool returns "Rejected by the policy" | The policy denies this action type; see the console's **Policy** page. |
| A tool returns "Invalid mail.send: …" | Target or payload don't match the action type's schema; the message names every problem. `GET /api/catalog` lists all schemas. |
| `405` on GET | Trimtab's endpoint is stateless and only accepts POST; current MCP clients handle this. |
