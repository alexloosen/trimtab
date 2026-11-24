# 0005. Agents connect through an MCP server over Streamable HTTP

Status: Accepted (implemented in phase 1b, work package 5)
Date: 2026-11-24

## Context

The action gateway must be the only way agents affect the outside world. Agents such as Claude Code, the Claude Agent SDK and third-party agents speak the Model Context Protocol (MCP). MCP servers can be reached over stdio (a local child process) or Streamable HTTP (a remote endpoint).

## Decision

- Trimtab exposes one MCP endpoint, `/mcp`, on the API server, using Streamable HTTP and the official `@modelcontextprotocol/sdk`.
- Agents authenticate with their token (see ADR 0004) in the `Authorization` header.
- Tools are typed per action type (`mail_send`, `ticket_create`, `git_push`, …) with input schemas, generated from the connector catalog. A typed tool tells the agent exactly what it may send; a generic "propose anything" tool would not.
- Every tool call becomes an action through the same service as the REST API. The tool result tells the agent what happened: executed (with the result), waiting for a human (with the action id), or refused (with the policy's reason).
- Read tools (`action_status`, `case_actions`) let an agent follow up on queued actions.
- The MCP adapter contains no business rules; it maps tools to service calls.

## Consequences

- One central gateway for all agents, wherever they run, with one place to authenticate, rate-limit and log.
- An agent configuration only needs a URL and a token.
- Agents can only offer what the catalog defines; a new kind of action needs a connector first. That is intended.
- The REST API remains for the console and for non-MCP integrations (e.g. n8n).
