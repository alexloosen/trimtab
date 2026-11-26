# Attaching an existing n8n pipeline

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

## 4. Run it and check

A ticket in the test list started the triage. The agent's result appeared in the pipeline tenant's Inbox as a T2 `clickup.triage`, with the comment the agent wrote. The pipeline admin approved it. Trimtab called the executor workflow, which wrote comment, tag and assignment on the ticket. Trimtab then called the waiting workflow back, which removed its lock tag and finished.

Each tenant then shows only its own data, and each has its own reports:

```powershell
npm run trimtab -- --tenant pipeline audit verify
```

The Reports page (or `GET /api/reports?from=…&to=…&format=pdf`) gives each tenant's evidence. In the run, the pipeline tenant's report counted one `clickup.triage`: proposed (#7), waited (#8), approved unchanged (#10), decided in 0.7 minutes.
