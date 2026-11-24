# 0016. Hard budgets for actions and model cost

Status: Accepted (implemented in phase 3, work package 4)
Date: 2026-11-24

## Context

Budgets so far (ADR 0007) count an agent's proposals before the proposal's transaction, so proposals arriving at the same moment can exceed a budget. They also only count actions: model cost is limited per run (`TRIMTAB_RUN_MAX_USD`) but not per agent, per pipeline or per day, so a pipeline that starts many runs has no ceiling.

## Decision

- **Action budgets become hard.** Usage is counted inside the proposal's transaction, under a per-agent advisory lock, so concurrent proposals see each other. The policy syntax stays as it is.
- **Cost budgets join them**, in the policy's `budgets:` with `usd` instead of `max`: per agent or for all agents, per run, hour or day. The runner checks them before it starts a run (a pipeline trigger is then skipped with the reason), and passes the smaller of the per-run limit and what is left of the agent's budget to Claude Code as `--max-budget-usd`. A run's cost counts once it is known (when the run ends); the per-run limit bounds the overshoot of runs in progress.
- **A pipeline-wide cost budget** sits in the pipeline file (`maxUsdPerDay`), because it is about how much a pipeline may spend, not about what an agent may do. When it is exhausted, the pipeline pauses itself (ADR 0014) and an incident is opened (ADR 0015).

**As built.** Cost budgets have `usd` and `per: run | hour | day` (rolling windows, like action budgets) and apply to each agent (a budget for all agents together was left out: the pipeline's daily limit covers that case); the policy keeps them apart from action budgets (`costBudgets`). The runner checks them when a run is started and again when it is launched, since other runs may have spent the budget while it waited; what is left, in cents, goes to the launcher, which passes the tighter of it and `TRIMTAB_RUN_MAX_USD` to Claude Code. An exhausted pipeline budget opens an incident with the trigger `budget` (migration 016). The default policy allows 3 USD per run and 10 USD per day for each agent; the reference pipeline 20 USD per day.

## Consequences

- No budget can be exceeded by racing it, except model cost by at most the per-run limit of the runs in progress.
- Cost is only as accurate as Claude Code's report of it. For subscription accounts it is an estimate of API-equivalent cost, which is still the right measure for a limit.
