# 0003. Policies as YAML files with a small custom evaluator

Status: Accepted
Date: 2026-11-24

## Context

Policies decide which agent actions run on their own, wait for a human or are refused. The people who must read and sign off on them include compliance officers and works councils, not only developers. General-purpose policy languages (OPA/Rego, Cedar) are powerful but hard for those readers, and add a runtime dependency.

## Decision

- A policy is a YAML file in the repository (`policies/`), reviewed and versioned like code.
- Rules map action type patterns (`*` one segment, `**` any number) to a risk tier with a plain-language reason. Tiers map to `allow`, `queue` or `deny`; a rule may override its tier's decision. The first matching rule wins; a fallback covers the rest.
- The policy version is its id plus a hash of the file, recorded with every decision.
- Parsing validates strictly and reports the offending path; unknown fields are errors.

## Consequences

- A non-developer can read the whole policy and the console shows it as a table.
- Since phase 4, a rule can also name one `agent` and `target` patterns, so the trust ramp can let one agent's actions through without loosening the rule for everyone. The first rule that applies still wins.
- Expressiveness is deliberately limited. Capabilities and budgets (phase 1b) extend the format; if rules ever need real logic, evaluating Cedar or Rego behind the same `evaluate()` interface remains possible.
- Changing the policy needs a server restart for now; policy changes as approved T3 actions come in phase 4. Since [ADR 0018](0018-policy-versions-in-the-database.md), the file only seeds the first version, and the active policy lives in the database.
