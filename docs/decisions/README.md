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
| [0007](0007-capabilities-and-budgets.md) | Capabilities and budgets in the policy | Accepted |
| [0008](0008-audit-anchoring.md) | Anchor the audit log outside its database | Accepted |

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
