# Controlled trial and recovery

The company trial is pending. Use a disposable installation with synthetic cases and isolated integrations. Keep participant observations, customer data, names and real configuration outside this repository. [Acceptance criteria](development-plan.md#phase-15--company-pilot) and [operational decisions](decisions/0041-operational-safety.md) describe the checks to repeat.

## Authority

| Principal | View | Propose | Approve | Administer |
| --- | --- | --- | --- | --- |
| Auditor | Tenant cases, evidence and reports | No | No | No |
| Approver | Tenant cases and evidence | Human follow-up where permitted | Queued actions within existing role checks | No |
| Administrator | Tenant records and setup | Policy changes | Independent approvals | Tenant users and settings |
| Agent | Assigned run context or agent API scope | Exact policy grants | No human decisions | No |
| CI reporter | Agent API scope | Grant no effect types | No human decisions | Attest one configured project and environment |

Use one restricted project per tenant. Roles are tenant-wide. Two restricted projects **cannot safely share a tenant** yet. Require separately administered GitHub repository access, protected branches, draft-only creation, no merge permission, no customer mail transport, no production deployment credentials and Shadow Mode off. Check effective policy and external repository rules independently. Do not rely on a UI filter for isolation. A trial requiring two human signatures is blocked until a quorum is implemented. An admin leaving must never relax independent policy approval.

## Identity and offboarding

Provision named local users and two active admins before enabling the gateway. Configure HTTPS and secure cookies. Set `TRIMTAB_IDENTITY_PUBLIC_KEY` to the dedicated Ed25519 public key (base64 SPKI DER) and `TRIMTAB_IDENTITY_BINDINGS` to a JSON array such as `[{"tenant":"default","subject":"fixture-42","userId":"reviewer"}]`. Use a unique immutable provider subject and a different signing key per installation. The deployment gateway owns the private key and authenticates the user with MFA. The provider decision and live integration are pending.

The console posts `{ "tenant": "default", "gateway": true }` to `/api/auth/login`. The trusted reverse proxy strips incoming identity headers and adds `X-Trimtab-Identity`. Its value is the base64url UTF-8 JSON body, a dot and the base64url Ed25519 signature over the encoded body. Fields are `audience` equal to `trimtab`, `tenant`, `subject`, `mfa` equal to true, a unique random `nonce` and `expires` as epoch milliseconds no more than 60 seconds ahead. Proofs are consumed once. Do not log headers or allow direct backend access. Disable the account in Trimtab and the provider, remove the mapping, revoke agent credentials separately and recheck all tenant sessions. Provider disablement alone cannot revoke existing Trimtab sessions.

If the gateway is down, preserve the gateway configuration, suspend ingress, recover the provider and test a fresh signed login. An installation operator with direct database access can use the existing audited CLI for maintenance. Never switch to a shared administrator account. Disable email and chat integrations in the trial. Verified self-service chat linking is outstanding.

## Isolated jobs

Set `TRIMTAB_REQUIRE_ISOLATION=on`, `TRIMTAB_ISOLATED_IMAGE` to the reviewed local image by digest and `TRIMTAB_ISOLATED_NETWORK` to a dedicated Docker internal network. The default `none` is suitable for offline tests only. Provision the MCP gateway on that network as `trimtab-gateway`. Allow only that service and the reviewed model proxy on the network. The installed image must contain no secrets and support UID/GID 1000, writable temporary storage and an appropriate CLI. The runtime command runs as the entry point. The only forwarded credentials are expiring run tokens. Host login, proxy variables and model keys are excluded. Additional mounts, including the current Gemini home mount, are rejected.

No external model endpoint is approved by default. Record the approved endpoint, processing region, retention and data classes privately before connecting a proxy. Restrict its egress outside Trimtab. Verify filesystem permissions with an actual run. The snapshot takes the current default branch. The transfer of reviewed commits into a governed push, PR-head checkouts and authenticated end-to-end model access remain open. No host fallback is allowed.

To reproduce the offline drill, set `TRIMTAB_DRILL_IMAGE` to a local digest-pinned image with Node and Git. Run `node --test apps/server/test/isolation.drill.ts`. Check the draft metadata and absence of containers after timeout or cancellation. The drill uses a synthetic repository in temporary storage. It never publishes a branch.

## Data handling

| Path | Contents and recipients | Control |
| --- | --- | --- |
| Mail, issues and case notes | Text, addresses, identifiers and attachments or links in tenant records | Synthetic input only. Restrict mailbox, tenant membership and backups. |
| Runtime and model | Instructions, context packs, case context, checkout and tools available to the job | Only approved endpoints and minimal grants. Review provider retention before use. |
| Run output | Temporary process output in server memory, final result and errors in Postgres | Treat output as sensitive. Never provide production credentials to a job. |
| Action and connector | Target, payload, approval and case reference. GitHub, SMTP or n8n receive the fields needed by that connector. | Review the destination, action schema and grants before saving. Keep unused integrations off. |
| Audit and anchors | Actors, subjects, event data and hashes in Postgres. Independent anchors hold sequence, time and digest. | Recognized credential patterns are redacted in new audit payloads before hashing. Never rewrite historical entries. |
| Reports and backup | Downloaded HTML/PDF, database dumps, separately held encryption key and anchor files | Restrict exports and backups to authorized operators. Store them encrypted, separately and with access logging. |

Pattern matching cannot guarantee that free text, screenshots, identifiers or output contain no sensitive values. Agree retention and deletion windows for messages, outputs, provider records, exports and backup copies before the trial. Audit retention is append-only. Reject prohibited data at ingress. A credential exposure requires revocation and an incident.

## Recovery rehearsal

1. Stop workers and preserve the previous build, database dump, corresponding settings key and independent anchor history. Test only on a fresh isolated database ending in `_test`. Keep test suites that reset the database away from restored evidence.
2. Restore the populated database under the old release. Ensure only the maintenance operator can connect. Point the new release at that copy and run `npm run db:migrate`. Record applied migrations and sequence. Keep connectors and agent launches disabled.
3. Validate saved settings using the separately held key. To rotate offline, supply `DATABASE_URL`, `TRIMTAB_SECRET_KEY` and `TRIMTAB_NEW_SECRET_KEY` via a secret manager and run `node apps/server/src/rotate-settings-key.ts`. Rotation takes the ownership lock, re-encrypts all tenant settings transactionally and verifies the new values. Activate the new key before restart. Keep the corresponding old key for older backups.
4. Verify the complete chain and compare every independent anchor **before enabling workers**. Preserve the independent copy. Stop on any discrepancy, lost settings key or unaccounted-for tail. Reconcile interrupted effects by action UUID and provider receipt, such as the outgoing mail Message-ID. Inventory orphaned containers before allowing new jobs.
5. Check authenticated `GET /api/ready` and inspect queue age, expired runs, uncertain attempts, failures, held types and anchor lag. The public `/api/health` only indicates liveness. After a successful rehearsal record operator, build digest, elapsed time, last verified and anchored sequence, recovery gap and remaining manual steps privately.

A second-operator restore and previous-release upgrade are pending. CI produces a commit-named console build and CycloneDX dependency inventory. Use `npm sbom --sbom-format=cyclonedx` to reproduce the inventory locally.

## Trial decision

Start with 3–5 internal tasks. Repeat the [usability tasks](usability.md) and resolve material blockers. Only with organizational authorization proceed to 10–20 comparable low-risk draft PRs in one project. Compare against similar prior tasks. Record review minutes, first reviewable PR time, rework, defects, cost, abandoned cases, manual recoveries, traceability and user explanations. Document a private decision to expand, repeat or stop. No trial result has been recorded.
