# 0064. Keep n8n as the implementation scheduler

Accepted, 2026-12-15

## Context

An approved ticket can stay in the queue after an interruption or a merge. We compared the five-minute implementation workflow with a direct REST worker to see whether moving the schedule would make intervention or recovery easier. Both used the same [step claim](0045-external-step-claims.md), policy and signed n8n executor. The worker owns specialized builds and checks. Trimtab owns the case, decisions and audit trail.

## Decision

Keep n8n as the **only scheduler for this implementation step**. The direct client stays in tests. It removed two resume callbacks, but the publication and merge executors still require n8n. A switch would give the worker responsibility for recovering pending reviews and remove the link from the case to the parent execution.

## Evidence

The [paired replay](../workers.md#rehearse-the-implementation-workflow) used the same synthetic ticket in fresh Postgres runs. Both routes kept one case across three revisions, survived three application restarts, confirmed a stop before publication and delivered one publication and one approved merge to a fixture. Each audit chain verified.

| Question | Existing n8n workflow | Direct candidate |
|---|---|---|
| What needs setting up? | The existing parent has 52 nodes and two waits. Its 21 HTTP nodes reference three distinct credentials. Retaining it needs no new service. | The exercise uses a reporter token and an expected worker header. Operating it would also require a supervised poller, queue access and durable storage for pending action IDs. |
| What must be maintained? | Keep the parent and bridge in sync at handoff. Test both wait branches after edits. | One sequence of reports, with no resume URLs. The client must own polling, retry timing and restart recovery. |
| What can an operator see? | The case shows the reporter, source rules, attempts, checks, approvals and results, with a link to the parent execution. | The same case evidence includes the direct execution ID. There is no linked execution log. |
| What happens after a lost response? | A lost callback can be recovered by reading the known action. A missing proposal ID requires inspecting the original attempt before proceeding. | Repeating each keyed proposal returned its original ID and status. Repeated outcome reads changed nothing. |

We ran five rounds on one Windows host. Each round exercised both clients in this repository and separately ran the existing workflow's generated expressions and cooperative bridge against the same test server configuration. The table shows milliseconds as median (minimum–maximum).

| Route | Hold through refused claim | Stop request through confirmation |
|---|---:|---:|
| Existing export expressions and worker bridge | 20 (19–27) | 87 (74–99) |
| n8n API replay in this repository | 20 (19–24) | 84 (74–120) |
| Direct REST worker in this repository | 22 (17–182) | 79 (69–217) |

Approval and the next checkpoint were immediate scripted steps. The ranges overlap. The timers exclude operator reading time, network latency, scheduled polling and real build cleanup. We compared setup and maintenance responsibilities without estimating staff hours.

## Consequences

No scheduler switch, migration or new permission is needed. The retry benefit comes from [proposal keys](0062-shared-ticket-workers.md), which n8n can also use. The current parent expects an unkeyed 201 response. Adopting keys would require handling a 200 receipt and testing lost responses on both proposal branches.

Reconsider a switch only with evidence for durable recovery and a tested rollback under one active scheduler. Preserve the existing reporter, case reference, claims, approvals and audit history. This decision covers only the implementation workflow.
