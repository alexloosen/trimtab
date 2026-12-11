# 0037. Structured implementation plans and automated plan-review gate

Status: Accepted  
Date: 2026-12-11  
Extends: [0012](0012-pipelines-as-event-rules.md), [0011](0011-human-decisions-outside-the-console.md)

## Context

Spec-driven development workflows (such as GitHub's `spec-kit`) show that catching missing requirements, wrong file paths, and architectural guideline violations *before* a coding agent writes code avoids wasted runs and makes human review faster.

Trimtab already has `plan.propose` (a `T2` human gate before `implementer` runs), versioned Context Packs injected into agent prompts, path-aware policy rules (`paths.any` / `paths.only` / `paths.none`), and a mandatory automated PR review gate (`pr.review`). However:

- `plan.propose` only carried `summary`, free-text `plan`, and `acceptanceCriteria`, so the policy engine could not escalate sensitive plans before coding started, and approvers had to edit plans as raw JSON.
- There was no structured pre-code review step by `reviewer` to catch ghost paths or guideline violations before notifying humans.

Embedding an external interactive CLI/markdown workflow (like `.specify/` + `specs/` files in the target repository) would duplicate state outside Postgres and the hash-chained audit log, add heavy token overhead, and fight Trimtab's headless sandboxed runner.

## Decision

Bring the high-leverage spec-driven patterns natively into Trimtab's control plane without new dependencies or database migrations:

1. **Structured `plan.propose` payload (backward-compatible):** Keep `summary` and `plan` required and add optional validated fields: `tasks`, `plannedPaths`, `assumptions`, `outOfScope`, and `guidelineChecks` (`pass` / `concern` / `na` against active Context Packs / repo guidelines).
2. **Path-aware policy evaluation on plans (propose and amend):** Feed normalized `plannedPaths` into `ActionService`'s `resolveEvidence` hook on both `propose` and `amend`. Missing `plannedPaths` fail closed as with verification artifacts. The shipped `policies/default.yaml` escalates plans touching `**/migrations/**`, `**/auth/**`, or `**/auth.*` to `T3` while keeping other plans `T2`.
3. **Structured `plan.review` action and optional pipeline gate:** Add built-in `plan.review` (`T1`, granted to `reviewer`) targeting `{ case, planActionId }` with `{ verdict, summary, findings }`. Derive `action.queued` (carrying `{ type, agent, tier }`) and `plan.reviewed` (carrying `{ agent, verdict }`) pipeline events from the audit log. When a tenant's active pipeline has a `reviewer` rule for queued `plan.propose` actions (enabled in `pipelines/customer-request.yaml`), Trimtab holds human notifications and blocks human approval until `plan.review` finishes, then surfaces the verdict and findings directly inside the plan card.
4. **Console ergonomics:** Render guideline checks, planned paths, tasks, criteria, assumptions, out-of-scope items, and automated plan-review verdicts inside `ActionCard`, and give `plan.propose` a structured editor in `AmendForm` instead of raw JSON.

## Consequences

- **Easier:** Approvers can triage plans in under a minute, steer them without editing raw JSON, and rely on path-aware policy escalation and independent pre-code review before `implementer` spends tokens.
- **No extra schema:** `plan.review` lives in the existing `actions` table and audit log; no new migration is required.
- **Trade-off:** Enabling automated plan review on every queued plan in `pipelines/customer-request.yaml` adds one read-only `reviewer` run per plan. Teams that want lower latency or cost on routine plans can narrow the pipeline rule to `when: { type: plan.propose, tier: T3 }` or remove the rule.
