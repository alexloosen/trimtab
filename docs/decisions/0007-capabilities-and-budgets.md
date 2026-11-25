# 0007. Capabilities and budgets in the policy

Status: Accepted (implemented in phase 1b, work package 6); budgets made hard and extended to model cost by [ADR 0016](0016-hard-budgets.md)
Date: 2026-11-24

## Context

Until now the policy rated action types, whoever proposed them: any registered agent could propose a deployment, and a looping agent could propose actions without limit. Least privilege per role and a guard against runaway agents are the next governance steps. Both belong in the same reviewed file as the rules (ADR 0003), so one document says what agents may do.

## Decision

The policy YAML gets two optional sections.

**`agents`: capabilities.** Each agent lists the action type patterns it may propose. A capability can constrain target fields with value patterns (`*` matches any characters), e.g. `git.push: { branch: "agent/*" }`. If the section exists, an agent that isn't listed may propose nothing. If it's missing, every registered agent may propose everything (useful for a first setup, shown as such in the console).

**`budgets`: rate limits per agent.** A budget counts an agent's proposals of the matching types in the last hour or day, excluding rejected ones. Beyond `max`, the action is queued for a human (default) or denied (`onExceed: deny`).

Evaluation runs in three steps, each of which can only make the decision stricter: rule (tier, decision, reason) → capability (deny if not granted) → budgets (the strictest exceeded budget). The evaluation records `limitedBy: capability | budget` in the audit log. The tier always comes from the rule, so a refused action still shows how risky it would have been.

Over MCP, an agent is offered only the tools for action types it is granted; target constraints are named in the tool description.

Since phase 4, rules use the same target patterns and can name an agent (`agent`, `target`), so the rule step can rate one agent's actions differently. Capabilities still decide what an agent may propose at all, and a rule can't widen them.

## Consequences

- Each role gets exactly the actions it needs, and the console shows it on the Policy page.
- Budgets are a soft limit: usage is counted before the proposal's transaction, so proposals arriving at the same instant can exceed a budget by a few. Hard limits and automatic pausing are phase 3's circuit breaker.
- Capability changes are policy changes and need a server restart, like rules.
- Adding a new agent means adding it to the policy as well as registering it; until then it can do nothing. That is the intended default.
