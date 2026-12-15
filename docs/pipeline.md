# Attaching an existing n8n pipeline

For an existing workflow, start with the [Settings form and importable n8n steps](shared-setup.md#workflow-owner).
An authenticated check verifies that n8n can reach Trimtab. Map one input item per execution. To add the test write,
pause new triggers, drain observations and choose **Add approval**. The case namespace stays unchanged.
Run `npm run test:n8n` with the cached `docker.n8n.io/n8nio/n8n:2.45.6` image to import the templates and exercise the wait loop and executor in a disposable, network-isolated container.

## Recovery in a custom workflow

Keep the action ID returned at proposal time. After a callback or a bounded wait, read
`GET /api/actions/:id/outcome` with the same registered agent token. Continue waiting while `event` is `pending`.
Only a confirmed `executed` result can advance a successful path. Retry a read or a failed observation individually.
If the proposal response itself disappeared, locate its action on the case before doing anything else.
Never use an incoming webhook body as authority to execute.

Running workers confirm every 15 seconds. Retry an identical snapshot after an interrupted report.
The governed ticket worker retries one observation and surfaces further failures at the source. It leaves an unknown
worker outcome open. Trimtab shows the current failure in the console. The governed implementation no longer maintains
a separate implementing lock tag or sends failure mail. Check existing source locks before rollout. A failed triage
can leave a review lock for a person to clear after checking the source. See [reconciliation](reference.md#workflow-recovery).

## Custom pipeline setup

How to put an agent pipeline that already runs on n8n under Trimtab's governance, as a tenant of its own ([ADR 0021](decisions/0021-tenants-as-schemas.md) to [ADR 0024](decisions/0024-n8n-connector.md)). The pipeline keeps its workflows and credentials. What changes is that it stops writing to the outside world itself: it proposes each effect to Trimtab, and an n8n workflow carries the effect out once Trimtab's policy, and where it says so a person, allowed it.

The recorded run behind this guide used a feature request triage: a workflow that picks a ticket, has an agent review it against the code, and writes the result back as a comment, a tag and an assignment. The run used a test list and a copy of the workflow; the team's live workflows stayed as they were.

## 1. Decide what the pipeline's effects are

List what the workflows write outside n8n and group it into action types a person can decide on. A triage result is one decision for a person, not three, so the run used one type, `clickup.triage`, whose payload holds the comment, the tag and whether to assign. Bookkeeping that only the pipeline sees, such as a lock tag, can stay in the workflow.

## 2. Create the tenant

Put three files in `tenants/` (ignored by git, see the `*.example` files there):

- **`tenants/pipeline.yaml`:** the tenant's settings, with `TRIMTAB_POLICY_FILE` and `TRIMTAB_N8N_FILE` ([ADR 0023](decisions/0023-configuration-per-tenant.md)).
- **`tenants/pipeline.policy.yaml`:** its policy. The run rated `clickup.triage` T2, since the ticket's creator and the team see the comment and it can't be taken back. It granted the agent `triage` that type and nothing else, and added a budget and a repeat breaker.
- **`tenants/pipeline.n8n.yaml`:** the action types with their schemas and webhooks, the n8n instance, the shared `secret` for signatures and a `token` for n8n's webhook authentication, both as `${VARIABLE}` references ([`tenants/example.n8n.yaml.example`](../tenants/example.n8n.yaml.example)).

Then:

```powershell
npm run trimtab -- tenant add pipeline --name "Existing n8n pipeline"
npm run trimtab -- --tenant pipeline user add admin --name "Pipeline admin" --role admin
npm run trimtab -- --tenant pipeline agent add triage --description "The pipeline's triage, in n8n"
```

The agent's token starts with `tt_pipeline.`, which is how Trimtab knows the tenant. Set the secret and the token in the server's environment and restart it. The log then says per tenant what runs for real, e.g. `[pipeline] n8n: clickup.triage through http://localhost:5678`.

## 3. Change the workflows

In n8n, create two Header Auth credentials:

- **The agent's token,** `Authorization: Bearer tt_pipeline.…`, for the calls to Trimtab.
- **The webhook token,** `x-trimtab-token: <the token>`, for the webhooks Trimtab calls.

Then, in a copy of the pipeline's workflow:

1. **Where the workflow wrote its result,** it opens a case (`POST /api/cases`), then proposes the action (`POST /api/actions`) with `callbackUrl: {{ $execution.resumeUrl }}`. With the ticket as `externalRef` (`clickup:<task id>`) and its `url`, every workflow that works on the ticket finds the same case, and the case page links to the ticket. A workflow that spends money before it proposes (an agent run) opens the case first: a paused agent's token is refused there, so a kill switch stops the run before it costs anything.
2. **Then it waits** at a Wait node ("on webhook call", POST, with a time limit). Trimtab calls the resume URL once the action is refused, rejected, carried out or has failed. The body says which, with the decision and the result.
3. **The writes move to an executor workflow:** a Webhook node on the path the n8n file names, authenticated with the webhook token and answering through a "Respond to Webhook" node. It does what the action says with the pipeline's own credentials and answers with a `summary`. Each call names the action (`actionId`), so a retry can be recognised, and is signed (`x-trimtab-signature`) for workflows that check signatures. A workflow that opens a pull request names it in its answer (`pullRequest: { repo, number, url, head, base, draft }`), so the case links it and approvers are told it waits for review. A workflow that pushed commits lists them (`commits: [{ repo, sha, subject, author, committedAt, url }]`), and the case timeline links each to the step that made it ([ADR 0027](decisions/0027-undo-every-step-and-link-its-commits.md)). Every type that changes something should have an `undo` webhook, so a person can take the step back or roll back the whole case; it gets the original action, its result and the undo action's id (`undoActionId`, the idempotency key of the undo) and reason. With a GitHub token for Trimtab (`TRIMTAB_GITHUB_TOKEN`, read access to the repository is enough for watching), its reviews and merge show on the case too. The call also names who decided and their comment (`decision`): an approver who answers the agent's open questions in that comment expects the answer to reach the ticket, so the executor writes it there with the result. The waiting workflow gets the same for a rejection, and should write the person's reason onto the ticket too, or the ticket is left without saying why nothing happened.

Approvers decide in the console, or by replying to the notification mail if Trimtab has a mailbox; a mailbox used only for that gets `TRIMTAB_MAIL_CASES=off`. A pipeline that had its own approval by mail can retire it.

From inside Docker, the n8n workflows reach Trimtab at `http://host.docker.internal:<port>`. Trimtab reaches n8n at the `baseUrl` of the n8n file, and only accepts resume URLs on that instance.

Pass `$execution.resumeUrl` unchanged. For a signed Wait URL, Trimtab accepts a single `signature` parameter of 64 lowercase hexadecimal characters on `/webhook-waiting/<numeric execution id>`. The signature authorizes the resume. Keep it out of the action payload, reason and logs. Trimtab consumes the stored URL before sending the callback and omits it from action responses and the audit log.

## 4. Run it and check

A ticket in the test list started the triage. The agent's result appeared in the pipeline tenant's Inbox as a T2 `clickup.triage`, with the comment the agent wrote. The pipeline admin approved it. Trimtab called the executor workflow, which wrote comment, tag and assignment on the ticket. Trimtab then called the waiting workflow back, which removed its lock tag and finished.

Each tenant then shows only its own data, and each has its own reports:

```powershell
npm run trimtab -- --tenant pipeline audit verify
```

The Reports page (or `GET /api/reports?from=…&to=…&format=pdf`) gives each tenant's evidence. In the run, the pipeline tenant's report counted one `clickup.triage`: proposed (#7), waited (#8), approved unchanged (#10), decided in 0.7 minutes.

## Runtime selection and failed checks

External workers can open or reuse a case with `POST /api/cases?includeAssignment=true` using their agent token. The response includes `assignment` with only the authenticated agent's runtime and model. A null assignment leaves the worker's local defaults in effect. Read it again on each job, keep it fixed for that job and reject unsupported runtimes. Only an administrator can change the assignment in Agents. This opt-in lets an external worker follow the console without a separate user session.

If a build or check actually ran and failed, record its evidence on the same case with `POST /api/cases/:id/verifications`. Use kind `checks`, status `failed`, a short summary and bounded, sanitized output for each check. If only the worker failed, report the run outcome below. A skipped step supplies no check result.

## Claim a step before starting work

Opening a case does not reserve work. A participating workflow can reserve one implementation per request revision, even when two schedulers pick the same ticket. For observation alone, go straight to [reporting](#report-external-activity).

1. Apply [migration 041](../packages/db/migrations/041_external_step_claims.sql) with `npm run db:migrate`. Check for `stepClaims: 1` and the expected reporter in [capabilities](reference.md#external-run-reports). Reconcile tickets already in progress or merged before switching. Earlier reports have no claim.
2. Select eligible tickets at the source. Skip ClickUp status types `done` and `closed` even if the approval tag remains after the PR tag disappears. Check the worker is available and open or reuse the case with its stable `externalRef`.
3. Before tagging the ticket or starting an agent, send this request to `POST /api/cases/:id/external-claims` with the same registered agent credential used to report the attempt.

```json
{
  "step": "implementation", "requestRevision": 1,
  "executionId": "n8n:842", "attempt": 1, "workflowId": "ticketReview"
}
```

**Continue only on `start` with an `externalRunId`.** Keep that UUID for the publication proposal and any checks. The claim already reported sequence 1. Start progress at sequence 2 and repeat the workflow ID. Send every action through the usual policy and approval path.

On `already_running` or `already_completed` end the execution quietly. On `needs_reconciliation` stop and compare the earlier execution, its actions and its PR before arranging more work. All three outcomes record why the poll skipped. Send no second report, failed verification, error tag or failure email. If the API is unavailable or the result is unknown, stop before the worker and inspect the execution.

**Reopen a ticket deliberately.** The ticket workflow reads a ClickUp Number field called `Implementation revision`. An absent or unset value means 1. To request another implementation after the merge, increment it to 2, return the ticket to an eligible status and follow the usual source approval procedure. Keep the same case reference. Let only people authorized to request work change this field. Do not derive it from a tag, modification timestamp, execution ID or review comment.

The [claim contract](reference.md#external-step-claims) describes which evidence counts. Completion applies to this implementation only. Follow up on a failed deployment separately.

## Report external activity

Use an isolated workflow and a synthetic ticket first. Stop on empty polls. Check the [reporting version and reporter](reference.md#external-run-reports) and secure an idle worker before opening a case. A busy response is a quiet retry on the next poll. Open or reuse the case with a stable `externalRef`, for example `clickup:FIT-43`. Use the returned case ID in each HTTP Request node. Opening a case or obtaining approval alone says nothing about whether an agent started.

Send each snapshot as JSON to `POST /api/cases/:id/external-runs` using the same registered agent's Header Auth credential throughout the execution. The token determines the tenant and reporter. Keep credentials on the server. Never include a token, customer text, log output or callback URL in these fields.

For example, n8n starts an execution. The case shows **Workflow · Agent status unknown**.

```json
{ "executionId": "n8n:842", "attempt": 1, "sequence": 1, "status": "running", "details": { "workflowId": "ticketReview" } }
```

Once the worker confirms the agent and stage, send a new snapshot. If the worker already knows both at the start, include them in sequence 1.

```json
{
  "executionId": "n8n:842", "attempt": 1, "sequence": 2, "status": "running",
  "reportedAgent": "implementer", "stage": "Editing",
  "details": { "workflowId": "ticketReview", "runtime": "codex", "durationMs": 15000 }
}
```

Send the next sequence for each confirmation. Repeat the agent and stage only while both are confirmed. Omitted labels clear on each update. A workflow waiting for a decision can report `"status": "waiting", "stage": "Approval"` and later return to `running`. End with `succeeded`, `failed` or `cancelled`. A reported success cannot satisfy a verification or release requirement.

For a blocking HTTP call, let the worker report stage changes and send a confirmation every 15 seconds. Stop its timer and finish pending writes before returning control to n8n. Use one sequence writer at a time. Return the final snapshot to the workflow so later approval and publication reports preserve known measurements. Leave out `costUsd` if any contributing call has unknown cost.

The [console](reference.md#case-activity) shows **Contact lost** after one minute without a running confirmation. A deliberate `waiting` report stays visible through a long approval. When contact is lost, inspect the linked execution and check governed actions before starting another run. The warning leaves the claim in place.

Save the start response's `id`. Send that value as `externalRunId` alongside a normal [proposal](reference.md#external-run-reports) or verification. For example, submit the following to `POST /api/cases/:id/verifications` after testing the indicated commit.

```json
{
  "externalRunId": "7ffb69e6-b6dd-4b3b-b592-b98f866508bc",
  "kind": "checks", "status": "passed", "summary": "Date filter tests passed",
  "headSha": "0123456789abcdef0123456789abcdef01234567",
  "checks": [{ "name": "Date filter", "status": "passed" }]
}
```

In **Inspect runs**, open the action to read its reason. Follow its PR, artifacts and checks there, even after a later retry. A sign-in failure before a proposal gets a failed observation only. A nightly regression can use the ticket's reference once that ticket exists. Keep raw diagnostics at the source.

If the source decides to skip without calling the claim endpoint, it can send a separate execution with a structured reason. Leave out `reportedAgent`. This records why the workflow did nothing. It cannot prove the ticket was completed.

```json
{ "executionId": "n8n:843", "attempt": 1, "sequence": 1, "status": "skipped", "skipReason": "already_completed" }
```

Use a unique execution ID per tenant, prefixed with the source instance if necessary. Concurrent work needs distinct IDs. For a real retry of a finished execution, increment `attempt` and start again at sequence 1. For a network retry of a report, resend the **identical body**. See the [API contract](reference.md#external-run-reports) for response codes.

An open case polls every three seconds. Compare the last confirmation with the source before retrying. **Inspect runs** shows execution IDs and attempts. **Timeline** includes every accepted snapshot. A case restart affects managed jobs only. Running external work still needs to be stopped at its source.
