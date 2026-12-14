# Controlled trial and recovery

The company trial is pending. Use a disposable installation with synthetic cases and isolated integrations. Keep participant observations, customer data, names and real configuration outside this repository. [Acceptance criteria](development-plan.md#phase-15--company-pilot) and [operational decisions](decisions/0041-operational-safety.md) describe the checks to repeat.

## Authority

Use `TRIMTAB_PROJECT_ACCESS` for restricted work in a shared tenant. Without an entry for a tenant, existing tenant-wide roles continue to apply. The effective human role is the lower of the person's current account role and the repository grant. Only an active admin named in `administrators` has tenant-wide authority in a restricted tenant.

| Principal | View | Propose | Approve | Administer |
| --- | --- | --- | --- | --- |
| Project auditor | Assigned cases, evidence and per-case audit events | No | No | No |
| Project approver | Same as auditor | Open work, add notes and request assigned runs | Amend, approve or reject in the assigned repository | No |
| Project admin | Same as approver | Same as approver | Same as approver | Restart or delete assigned cases and reconcile stopped attempts |
| Named tenant admin | All repositories, unbound cases, reports, audit and configuration | Tenant policy changes | Project actions and independent policy approvals | Users, agents, configuration and tenant controls |
| Project agent | Its one repository, further restricted by run tokens | Project actions within policy grants | No human decisions | No |
| CI reporter | Assigned repository only | Grant no effect types | No human decisions | Attest the configured release only with the separately pinned credential |

### Configure two projects

Provision distinct accounts and tokens. Keep two active named tenant admins for independent policy review. Configure this JSON as one environment value on the service host. A complete single-line example is in [the environment template](../.env.example). Changes take effect on a server restart.

```json
{
  "default": {
    "administrators": ["owner", "deputy"],
    "repositories": {
      "team/alpha": {
        "users": { "alice": "approver", "peer": "approver", "observer": "auditor" },
        "agents": ["writer"],
        "twoApprovals": ["pr.open"]
      },
      "team/beta": {
        "users": { "bob": "admin" },
        "agents": ["builder"]
      }
    }
  }
}
```

Use canonical lowercase `owner/repo` names. People can have different roles across repositories. Each agent ID belongs to one repository. Unassigned credentials have no work access. Use separate role IDs for managed agents, restrict each runner and provider credential independently, and grant only the needed action types in the policy. Keep GitHub branch protection and final merges in GitHub. Give the pilot no production credentials.

Stop ingress and reconcile existing work before enabling restrictions or changing assignments. Review pending and already approved actions and previously queued jobs. The migration leaves earlier cases unbound and visible only to named tenant admins under these restrictions. New project work carries its repository from creation. Keep old repository entries with empty grants when retiring a project. Startup refuses to drop protection for a repository with case history, including deleted cases.

**Approval rules.** The example requires two distinct human approvals for every `pr.open` in `team/alpha`, even when the policy normally allows it. A denial still wins. Other operations follow their normal policy unless explicitly listed. The first approval leaves the action queued. The second requires a different, currently authorized person. Neither a proposal nor an amendment counts as a vote. An author or editor cannot approve a two-person action. Editing clears the vote, a rejection ends the request and a disabled first voter must be replaced. The tenant policy always requires independent review even if only one active administrator remains.

**Pilot limits.** Project agents may propose `plan.propose`, `plan.review`, `git.push`, draft `pr.open`, `pr.comment`, `pr.review` and `issue.comment`. GitHub targets must match the case repository. The pilot disables Shadow Mode, inbound mail and mail or chat decisions. Use console decisions. Tenant-wide exports, administration and recovery require a named tenant admin. Keep general n8n workflows, customer mail, deployment actions and any work requiring separate policies, connectors or audit custody in separate tenants. [ADR 0052](decisions/0052-project-access.md) describes the boundary.

## Identity and offboarding

Use the deployment's signed MFA gateway as the [sign-in provider for Trimtab](decisions/0056-chat-ownership.md). The organization chooses and qualifies its upstream identity service privately. Keep two named administrators available. Provision local users, assign tenant roles and repository grants, then configure HTTPS and secure cookies. Set `TRIMTAB_IDENTITY_PUBLIC_KEY` to the dedicated Ed25519 public key (base64 SPKI DER) and `TRIMTAB_IDENTITY_BINDINGS` to a JSON array such as `[{"tenant":"default","subject":"fixture-42","userId":"reviewer"}]`. Bind one immutable subject to one local user per tenant. Use a different signing key per installation. The gateway holds the private key and authenticates the person with MFA.

The console posts `{ "tenant": "default", "gateway": true }` to `/api/auth/login`. The trusted reverse proxy strips incoming identity headers and adds `X-Trimtab-Identity`. Its value is the base64url UTF-8 JSON body, a dot and the base64url Ed25519 signature over the encoded body. Fields are `audience` equal to `trimtab`, `tenant`, `subject`, `mfa` equal to true, a unique random `nonce` and `expires` as epoch milliseconds no more than 60 seconds ahead. Proofs are consumed once. Do not log headers or allow direct backend access. Disable the account in Trimtab and the provider, remove the mapping, revoke agent credentials separately and recheck all tenant sessions. Provider disablement alone cannot revoke existing Trimtab sessions.

If the gateway is down, preserve the gateway configuration, suspend ingress, recover the provider and test a fresh signed login. An installation operator with direct database access can use the existing audited CLI for maintenance. Never switch to a shared administrator account. Keep the trial on console decisions. Before enabling the trial, use a test subject to verify MFA, rejection in another tenant, replay protection, disablement, existing session refusal and administrative recovery. Record results privately.

While the gateway is active, provisioning a user through the API returns no password. Local password changes and resets through the console or API are disabled. Bind the new account to its provider identity and test a fresh sign-in.

Disabling a Trimtab user ends all sessions and clears verified Slack and Teams links. Re-enabling requires a fresh login and new proof. On installations where chat approvals are allowed, follow [chat ownership](reference.md#chat-ownership) to configure the signed commands. Migration 047 invalidates all older contact-form claims. The gateway and project restrictions disable the interactive channels even when signing secrets exist.

## Docker staging

Use a dedicated staging tenant outside the restricted draft-PR trial and a dedicated Docker engine with no production access. The server account needs the Docker CLI and access to that engine. Keep engine permissions and network controls with the operator. This option is off by default. It stops one version before starting the other, so plan for downtime.

1. Provision two containers on the same engine for the same service and routing. Use non-privileged, read-only containers, no automatic restarts and meaningful Docker health checks that settle within 30 seconds. Review the image, command, mounts, routing, secrets and probe independently. Avoid writable application mounts, privileged devices and host sockets. Set labels `io.trimtab.environment=staging`, `io.trimtab.repository=example/app` and `io.trimtab.tenant=default`, substituting the enrolled repository and tenant.
2. Leave the baseline running and healthy and the candidate newly created. Record each full container ID and the distinct immutable `.Image` values from `docker inspect`. Test the candidate image independently in CI before reporting it. Configure `TRIMTAB_RELEASE_FEEDS` at installation level and restart. Use the [example](../.env.example) with the hash of a dedicated CI token. Do not register n8n actions of the same names.
3. Give the reporter no proposal grants. Grant only the designated staging agent the [two deployment actions](reference.md#docker-engine). After the matching PR merges, send `tested` through the pinned feed. Inspect the candidate, previous digest and commit before approving promotion. A probe failure blocks delivery. Open an incident linked to the case, compare the proposed fallback against the tested event and approve rollback separately.
4. Confirm the restored digest, healthy probe, decision and incident in **Release progress**. Verify the actual service independently. Keep the merged source change visible. If either slot is uncertain, halt processing, inspect both containers and [reconcile the attempt](shared-setup.md#check-an-uncertain-action). Never send a fabricated health event to unblock delivery. Keep production credentials and rollouts in the existing deployment system.

For a local rehearsal, start the test database, set `TRIMTAB_DRILL_IMAGE` to an already available Linux image pinned with `@sha256:…` containing Node.js and a shell, then run `npm run test:staging`. It resets `DATABASE_URL_TEST`, creates isolated HTTP 200 and 503 fixtures without pulling images or publishing ports, and removes its own containers and images. The [drill](../apps/server/test/staging.drill.ts) uses synthetic identities. Live routing, the CI build chain and operational permissions still require an authorized site rehearsal.

## Isolated jobs

The operator controls mandatory isolation for every managed role and tenant on the installation. Keep the existing personal setup unchanged unless you enable this mode. Read [ADR 0055](decisions/0055-isolated-runs.md) before switching. Drain or requeue work when changing the requirement.

1. Set `TRIMTAB_REQUIRE_ISOLATION=on` and `TRIMTAB_ISOLATED_IMAGE` to an approved local image by SHA-256 digest. The image must contain Git, the repository toolchain and a Claude Code or Codex compatible command. The command runs as the entry point with UID/GID 1000, read-only root, temporary home and a single workspace mount. Check ownership on the deployment host. Exclude embedded secrets, login files and additional mounts. The Gemini launcher requires a separate home mount and is unavailable in this mode.
2. Set `TRIMTAB_ISOLATED_NETWORK` to the name of a dedicated internal Docker bridge. The default `none` supports offline tests only. Provide `trimtab-gateway` at the configured Trimtab port. Relay only authenticated `POST /mcp` calls to this installation. Preserve the bearer header without logging it. The job receives a case-scoped expiring token and a Git author identity. Keep database, GitHub and model credentials outside the image and workspace.
3. Set `TRIMTAB_ISOLATED_MODEL_URL` to an HTTP or HTTPS origin on `trimtab-model`, for example `http://trimtab-model:8080`. The image command must read `TRIMTAB_MODEL_URL` and configure its client to use that proxy. Do not rely on stock CLI defaults. The proxy authenticates upstream and restricts destinations, models, request size, logging and retention. Never forward the MCP token to the model.
4. Limit the bridge to the two services and jobs. Enforce host, DNS, inter-job and outbound filtering separately. Record the approved upstream endpoint, account, region and retention privately before sending any [case content or source](data-handling.md#before-connecting-a-service). No external model is approved by default. Check authenticated readiness for missing image, network or service names. Docker inspection checks membership only. Verify the wrappers and actual egress rules independently before using real data.

An isolated review pins the case PR at queue time and checks its remote SHA on launch. Request a fresh review after a change. A write job can only push its assigned branch and request a draft into the default branch. The executor can still push the verified commit after checkout removal. Approval rules still apply. See [run selection and limits](reference.md#agent-runs).

### Rehearse locally

Set `TRIMTAB_DRILL_IMAGE` to a locally available image by digest with Node and Git. Run `npm run test:isolation` with a disposable `DATABASE_URL_TEST` ending in `_test`. It resets that database. Run this separately from other database tests.

The [offline drill](../apps/server/test/isolation.drill.ts) checks timeout, cancellation and removal. The [connected drill](../apps/server/test/isolated-workflow.drill.ts) creates a temporary internal bridge, synthetic model, local bare remote and fake GitHub API. It relays MCP over private pipes to the actual handler. A writer runs tests and proposes a commit. After checkout removal a test approver authorizes the push and draft PR. A second container reads the PR revision and proposes a verdict. The test checks that cross-case requests fail, expired run credentials stop working and no job container or checkout remains. It needs no upstream account or published port.

## Data handling

Review the [case and integration inventory](data-handling.md) before connecting any service. Record approved recipients, allowed data, provider retention, export access and disposal dates privately. Check the recipient shown under **Settings → Integrations** before a test sends credentials. Leave customer mail, chat decisions and general workflows out of the project trial.

Restricted tenants enforce both categories of payload checks, accept text evidence without screenshots and show live run status only. The final result and diagnostic still enter Postgres after filtering. Reviewers must check the actual code and supporting material for other sensitive information. A credential exposure requires revocation and an incident.

## Recovery rehearsal

1. Follow [Backups and checks](installation.md#7-backups-and-checks). Pause ingress, disable automatic restarts and stop workers gracefully. Restrict database access to the maintenance operator. Preserve the previous build, backup, corresponding settings key and independent anchor history in their separate locations.
2. Run `db rehearse` with the target build and recovered key and anchors. It restores to an isolated database, compares the original evidence, migrates all schemas and checks each tenant again. Record the migrations, time and last verified sequence per tenant. Any missing key, failed decryption, mismatch or unaccounted-for tail stops the exercise. Check for independent anchors newer than the backup.
3. During an actual recovery restore to an empty database. After migrating it, run `db verify-recovery` on that database **before enabling workers**. This command checks the supplied evidence without writing to the database. Keep suites that reset databases away from restored data. Leave the original installation intact until the replacement passes.
4. [Reconcile interrupted effects](shared-setup.md#check-an-uncertain-action) by action UUID and provider receipt, such as the outgoing mail Message-ID. Inventory orphaned containers before allowing new jobs. Check queued approvals and held actions. Resolve uncertainties with an operator before re-enabling external effects.
5. After an authorized restart check authenticated `GET /api/ready` and inspect queue age, expired runs, uncertain attempts, failures, held types and anchor lag. The public `/api/health` only indicates liveness. Record operator, build digest, end-to-end elapsed time, last verified and anchored sequence, recovery gap and remaining manual steps privately.

**Key rotation is a separate operation.** Follow the [offline rotation procedure](data-handling.md#rotate-the-settings-key) after verifying recovery. Preserve the matching old key for retained backups. Capture a new backup with fresh independent anchors after rotation.

The [automated exercise](roadmap.md#backup-and-recovery) used an earlier Git build and disposable data. A second operator will repeat the guide [after roadmap development](roadmap.md#after-the-roadmap). CI includes the recovery test, a commit-named console build and CycloneDX dependency inventory. Use `npm sbom --sbom-format=cyclonedx` to reproduce the inventory locally.

## Trial decision

Start with 3–5 internal tasks. Repeat the [usability tasks](usability.md) and resolve material blockers. Only with organizational authorization proceed to 10–20 comparable low-risk draft PRs in one project. Compare against similar prior tasks. Record review minutes, first reviewable PR time, rework, defects, cost, abandoned cases, manual recoveries, traceability and user explanations. Document a private decision to expand, repeat or stop. No trial result has been recorded.
