# Connect workers to a shared ticket

Use **Settings → Workflows → Connect a worker** when several n8n workflows or independent programs work on the same ticket. For example, an intake workflow, a review workflow and a local delivery worker can all use `fitness:42`. Each owns its own report stream. All three appear on one case.

[Desktop guide](images/connect-worker-light.png) · [Phone guide](images/connect-worker-phone-dark.png)

## Choose the identity and case

1. Select an active external agent or register a worker. Save the new token once in the worker's secret manager. For n8n, use Header Auth with the name `Authorization` and the value `Bearer`, a space and the token. Name the credential after its tenant and agent. Never paste the token into a workflow field.
2. Check the tenant, repository access and [policy grants](reference.md#policy) for the intended actions. The worker acts with its own permissions. Limit who can call or edit a workflow that holds its credential. Use a separate identity for each trust boundary.
3. Pick one stable, source-qualified `externalRef` and use it in every client for that ticket. The project binding must match. A restricted agent uses its assigned repository. Use distinct steps for different jobs and the same step and request revision for competing schedulers.
4. Test with a disposable ticket. The original **New connection** wizard uses its own `workflow:<connection ID>:<reference>` namespace and optional test ledger. Connecting a worker preserves those cases and mappings. It does not merge them with tickets keyed by a bare reference.

## Add a helper to n8n

Choose **Download credential check**, import the file and run it manually with the selected credential. Expect the registered reporter ID. This read verifies the credential. Check actual reports and actions separately to establish coverage.

The remaining downloads are inactive [n8n sub-workflows](https://docs.n8n.io/integrations/builtin/core-nodes/n8n-nodes-base.executeworkflow/). Import each one you need, assign the same Header Auth credential on **every** HTTP node, restrict the allowed callers and publish the helper. In the parent, add **Execute Sub-workflow**, select the imported helper and wait for completion. Pass exactly one item. Keep the parent inactive while testing.

| Helper | Supply from the parent | Continue when |
| --- | --- | --- |
| Claim ticket step | `externalRef`, `title`, `step`, numeric `requestRevision`, `execution` = `{{ String($execution.id) }}`, `workflow` = `{{ String($workflow.id) }}`. Leave `source` empty unless you know the [queue and trigger](reference.md#external-step-claims). | **Only** `outcome === 'start'` with a `run` object allows work. Keep the returned object for this attempt. |
| Report activity | `run`, numeric `sequence` beginning at 2, `status`, `stage` and optional `reportedAgent`. | Send the next snapshot when work changes. Repeat an identical sequence only to retry delivery. |
| Propose action | `run`, stable `proposalKey`, catalog `type`, `target` and `payload` objects, and a short `reason`. | Save the returned `id`. Remove the original provider write before enabling this route. |
| Read outcome | `actionId` from the proposal's `id`. | Wait between reads while pending. Check the returned action ID, final status and destination evidence. Report a refusal or failure on the matching run. |

If the parent node is called **Claim**, the expression `{{ $('Claim').first().json.run }}` retrieves the run after intervening nodes. An n8n child has its own execution ID. Passing the parent's IDs keeps the history and execution link on the original workflow. Each parent execution uses attempt 1.

On a failed check, missing grant, timeout or unexpected response, stop the branch. A repeated claim may find that the first response was lost after a grant. Inspect that attempt before any restart. Never treat a retry, an empty result or a reporting failure as permission to run.

**Pause new starts** applies to future grants. These helpers do not advertise cooperative stopping. Stop an in-flight workflow in n8n. A worker that implements safe checkpoints can separately opt into the command protocol below.

## Discover existing steps

Use this path when you need to identify the parent, reporter and effect behind an existing automation. Skip discovery for direct clients and for parents that only need the standard helpers.

[Desktop view](images/workflow-discovery-light.png) · [Dark view](images/workflow-discovery-dark.png) · [Phone view](images/workflow-discovery-phone-light.png) · [Dark phone view](images/workflow-discovery-phone-dark.png)

### Give the server read access

1. Use a separate [n8n API key](https://docs.n8n.io/api/authentication/) with workflow read access. Limit the account to the workflows this tenant should see. Keep the key in the server's environment. Keep the worker's Trimtab token in its n8n Header Auth credential. The two credentials serve opposite directions.
2. Set `TRIMTAB_N8N_DISCOVERY_URL` to the n8n base URL, for example `https://workflows.example.org`, and `TRIMTAB_N8N_DISCOVERY_API_KEY` to the read key. Use HTTPS except for local loopback. Omit `/api/v1`, query parameters and credentials from the URL. A named tenant uses its own YAML settings and a secret reference such as `${REVIEW_WORKFLOW_KEY}`. The two settings are independent of webhook delivery.
3. Load the settings during a planned server restart. Migration 050 adds the connection and evidence tables. The server applies pending migrations at startup. Verify operator access before connecting a parent.
4. As an administrator, open **Settings → Workflows → Discover workflows**. The server follows [n8n pagination](https://docs.n8n.io/api/pagination/) with read requests. Opening Settings alone reads local state. The browser receives names, IDs, suggested roles, disabled flags and version fingerprints. Keep names free of sensitive information. Parameters, sample data, credentials and expressions stay out of responses and audit entries.

### Connect one step

1. Choose a parent and node. For published workflows Trimtab uses the running definition. An inactive workflow shows its saved draft. Nodes without usable IDs need a stable ID before they can be mapped. Suggestions are based on the node type, operation and HTTP method. Check their meaning against the workflow.
2. Pick the reporting worker and a stable ticket step key such as `review-plan`. Choose a mode and **Save draft**. A trigger supports observation only. A governed write requires a real action type available to this worker outside Shadow Mode. Mapping a step does not grant any additional permissions.
3. Pause the source of new tickets and drain work. Import **Download step helper** into n8n, select the assigned credential, restrict its callers and publish the helper. Add **Execute Sub-workflow** to the parent. Call it once per ticket and wait for its result. This replaces **Claim ticket step** for this mapping. Pass `externalRef`, `title`, `workflow` = `{{ String($workflow.id) }}` and `execution` = `{{ String($execution.id) }}`. For control or governance, also pass a positive numeric `requestRevision`.
4. For a governed write, **disable the selected original node** and keep it in place for verification. Remove any parallel path to the same effect. Pass the returned run to **Propose action** with the chosen type and a stable key. Use **Read outcome** with the resulting action ID. Only a matching executed outcome confirms the write. A pending decision, rejection, error or timeout must never fall back to the original write.
5. Save the parent and publish the intended version while the source stays paused. Import **Download step check**, select the same credential and run it manually. It verifies the reporter and reads the selected definition without opening a case or dispatching an action. Review the checked version and click **Activate step**. Activation changes Trimtab only. Use a disposable ticket before resuming the source.
6. Pass the returned run to **Report activity** starting at sequence 2, including a terminal report. Distinct nodes in one execution have separate runs. Use **Open latest case** to inspect reports, decisions and proposals in order.

| Mode | Parent behavior | Strongest evidence shown |
|---|---|---|
| Observe only | Record an observation and keep the run for reports. `observed` carries no start permission. A retry can return `already_reported`. | **Observed** after the first bound report. |
| Control starts | Run work only for `start` with a run object. Stop on any other response or missing response. | **Controllable** after a grant. A case hold can prevent future starts. |
| Govern a write | Follow the same start rule and send one keyed proposal through Trimtab. | **Policy-enforced** after real execution with matching policy evidence on that run. |

**Unverified** is the starting state, including after a successful test. A heartbeat or approval alone cannot establish enforcement. Coverage describes the latest bound run of the current activation. A separate direct write or a caller that ignores a grant remains outside this evidence. Trimtab cannot infer every branch or prove a workflow has no bypass.

### Change or disconnect a step

Each start rereads the parent. A changed definition, unavailable reader or changed credential blocks the helper. Scan again to compare the current parent with saved connections. After edits, drain work and rerun the manual check for each affected step, then activate the checked versions. A new check invalidates the previous activation. A renamed or replaced node, changed source, different action or new reporter requires a fresh mapping and helper.

To retire a connection, pause the parent, check open work and use **Disconnect step**. This blocks new starts and new proposals on the mapped runs. Pending actions still follow their own policy and recovery paths. Existing history, holds and ticket revision checks survive. A replacement starts without evidence from the old mapping.

## Direct REST worker

All paths below start at `/api`. Send the same two headers on every call. Use HTTPS for a shared service. The address and expected worker come from trusted local configuration.

```sh
curl --fail --silent --show-error \
  -H "Authorization: Bearer $TRIMTAB_TOKEN" \
  -H "X-Trimtab-Worker: default/trainer" \
  "$TRIMTAB_URL/api/external-runs/capabilities"
```

Check for `reporterId: "trainer"`, `version: 2`, `stepClaims: 1` and `proposalKeys: 1`. On this server, the optional worker header rejects a different tenant or agent, including a managed job credential. The bearer token establishes identity. An older server may ignore the header, so check the capabilities before work.

### Open and claim

```http
POST /api/cases
Content-Type: application/json

{"externalRef":"fitness:42","title":"Export a training plan","source":"ticket-worker"}
```

Both 200 and 201 return a case with an `id`. Reuse it as `:caseId`.

```http
POST /api/cases/:caseId/external-claims
Content-Type: application/json

{"executionId":"trainer:job-72","attempt":1,"step":"delivery","requestRevision":1}
```

Continue only on `start`. Keep the returned `externalRunId`. For `already_running`, `already_completed` or `needs_reconciliation`, end this path without running the worker or writing to the source. Increasing a revision is a deliberate new request. A success report alone cannot prove a previous external effect. Check the [completion rules](reference.md#external-step-claims).

### Report activity

```http
POST /api/cases/:caseId/external-runs
Content-Type: application/json

{"externalRunId":"<grant UUID>","executionId":"trainer:job-72","attempt":1,"sequence":2,"status":"running","stage":"Preparing export"}
```

Keep the execution, attempt and workflow ID stable. Pass the grant UUID so a mismatched report fails. Use increasing sequence numbers, complete snapshots, regular confirmations while running and a terminal `succeeded`, `failed` or `cancelled` report. A worker that only observes an existing process can instead [start reporting](reference.md#external-run-reports) at sequence 1 without a grant. Observation cannot prevent another start.

### Handle a stop

Check for `workerCommands: 1` before adding `"controls":{"stop":true}` to a claim. Read `command` on report responses or call `GET /cases/:caseId/external-runs/:runId/command`. Check the run ID. Send `{"actionId":"<command UUID>","status":"acknowledged"}` to `POST /cases/:caseId/external-runs/:runId/receipt`. Stop at a safe checkpoint, clean up, then send `confirmed` for the same action. If handing off to another process, send the last running report with `handoff: true` and check the response before proceeding. Follow the [full protocol](reference.md#worker-commands) for uncertain outcomes and conditional source locks.

### Propose one write

```http
POST /api/actions
Content-Type: application/json

{
  "caseId": "<case UUID>",
  "externalRunId": "<grant UUID>",
  "proposalKey": "delivery-note",
  "type": "ticket.comment",
  "target": {"board":"training","ticket":"42"},
  "payload": {"body":"The export is ready."},
  "reason": "Record the completed export on the request."
}
```

A keyed submission returns 200 with only `id` and `status`. Use a stable key per intended write on this attempt, up to 64 lowercase letters, digits, dots, underscores or hyphens, beginning with a letter or digit. On a lost response, repeat the original request unchanged. The same key and content return the existing action, including after a human amendment. Changed content returns 409. Never generate a new key to bypass a rejection or retry an uncertain effect. Calls without a key keep the original 201 response and can create a new proposal each time.

Read `GET /actions/:id/outcome` using the proposing agent's credential. A pending action can still be approved, rejected or executed. Check the terminal result before reporting completion. Review Shadow Mode, simulated connectors and real provider receipts before relying on enforcement. The proposal key prevents duplicate Trimtab actions. The executor must also handle repeated deliveries using the action ID.

## MCP support

An external MCP client can use `open_case` with the same `externalRef`, propose through an available action tool and inspect its own `action_status`. MCP action tools currently lack the external run ID and proposal key. Use REST for bound proposals, step claims, activity reports and command receipts. Avoid submitting the same write through both transports.

## Verify the integration

- `npm run test:n8n` imports the generated helpers into a disposable container using the locally available pinned n8n image. It runs a synthetic parent against a loopback fixture with networking disabled.
- `node --env-file-if-exists=.env --test apps/server/test/worker-kit.test.ts` exercises two workflow identities and a direct worker against a disposable Postgres test database. It checks concurrent delivery, amendments, identity mismatches and the audit chain. Run it separately from other suites that reset the test database.
- [ADR 0062](decisions/0062-shared-ticket-workers.md) records the identity and retry boundaries.
- `node --env-file-if-exists=.env --test apps/server/test/workflow-steps.test.ts` exercises the [discovery boundary](decisions/0063-workflow-step-evidence.md) with a loopback n8n fixture, a local delivery fixture and disposable Postgres. Run it separately from other database suites.

## Rehearse the implementation workflow

Run `npm run test:orchestration` from the repository root with local Postgres running. It resets `DATABASE_URL_TEST` before each route. Use only a disposable database ending in `_test` and run this separately from other database suites. Both tests also run under `npm run check`.

The [replay](../apps/server/test/implementation-routes.test.ts) starts with the same eligible ticket, `clickup:43`, and the same `implementer` identity in each clean database. The n8n path reproduces the parent and bridge API requests. The direct path keeps reporting and keyed proposals in one client. Both exercise the server's authenticated routes, policy, executor and audit verification. The [fixture](../apps/server/test/implementation-fixture.ts) supplies synthetic build evidence and intercepts the signed webhook calls. The command needs no workflow export, provider credentials or running n8n instance.

| Source revision | Exercise | Expected result |
|---|---|---|
| 1 | Lose contact after the grant. Restart the application and poll again. Record an administrator's check of the worker and destination. | No second start. The next revision is blocked until reconciliation. The original grant stays consumed. |
| 2 | Hold the step after selection, then submit that stale claim. Restart, resume and race two polls. Request and approve a stop at the next checkpoint. | The hold blocks the stale claim and survives restart. One poll wins after resume. The worker acknowledges and confirms the stop. No publication occurs. |
| 3 | Submit a passing check and propose publication. Restart while merge approval is pending. Read both outcomes without using callbacks, then poll the still-eligible source again. | The merge waits for the approver. Repeated reads and the last poll add no write. The original attempt has one check, two action IDs and a matching merge receipt. |

Read `holdMs` from submitting the hold through refusal of the stale claim. Read `stopMs` from requesting the stop through the confirmed receipt, including scripted approval and execution. Compare several runs on the same host. These diagnostics have no pass threshold. The [decision record](decisions/0064-implementation-scheduler.md) separates the repeatable API measurements from the independent check of the existing workflow export.
