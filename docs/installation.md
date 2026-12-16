# Installing Trimtab on a server

For a shared Windows host, follow the [packaged setup and handover guide](shared-setup.md).
The server needs the ZIP, Node.js 24 or newer and Docker with Linux containers and Compose. A fresh server starts locally. For another PC use [Windows LAN pairing](shared-setup.md#connect-a-windows-desktop) or a [company HTTPS endpoint](shared-setup.md#company-https). Colleagues sign in through their browsers.
Keep workflow credentials on n8n and database access on the service host.

## Windows package checks

Maintainers build the distribution on Windows after `npm ci` using `npm run package:windows`.
The build uses the 64-bit .NET Framework C# compiler included with Windows for the desktop tool. It produces `dist/Trimtab-Windows.zip` and `dist/Pair Trimtab.exe`, each with a SHA-256 file. Distribute the checksums over a trusted channel. The standalone executable is also included in the ZIP. See [ADR 0058](decisions/0058-lan-pairing.md).
Run `npm run test:package` against the disposable test database after packaging. This opens two browser sessions
on the extracted server, restarts that server and verifies continued reporting after the clients close.
Run it separately from other tests that reset Postgres. [ADR 0049](decisions/0049-shared-distribution.md) covers the packaging trade-offs.

For the [unattended startup](shared-setup.md#unattended-startup) rehearsal, use Windows with Chrome, Windows PowerShell, Docker Desktop running Linux containers and the local `postgres:17-alpine` image. Run `npm run test:handover` after packaging. Both tests compare the archive with its checksum before extraction.

The handover test invokes the packaged launcher in a fresh temporary folder with private loopback ports and a new Compose project for `trimtab_test`. It never uses the checkout's database URL. The test simulates an inaccessible Docker engine, checks that no project was created and retries without a DNS prompt. The administrator signs in on loopback. The LAN listener serves two roles over HTTPS with a temporary certificate trusted only by the test clients. The exercise includes a synthetic Observe workflow, an encrypted setting, administrator restart, database interruption, service recovery and audit verification. The test removes its own container and volume. No scheduled task, firewall rule or machine certificate is installed. Repeat the [operator checks](shared-setup.md#handover-check) on the target network.

## Installation from source

How to run Trimtab for a team, on a server of its own or next to the pipeline it governs. The [README](../README.md) covers development; this guide covers an installation people rely on. Attaching an n8n pipeline is described in [pipeline.md](pipeline.md).

Review [controlled trials and recovery](pilot-runbook.md) before upgrading. The [automated rehearsal](roadmap.md#case-oversight) covers migrations 039–048 from a populated build at 038. Older plan reviews, approval links and unpinned merges need fresh review. Stop the previous server before starting this version. The installation requires a direct Postgres session for the ownership lock.

Upgrade the server and console together. Migration 048 adds an empty table for [external step holds](reference.md#hold-new-starts). Existing claims, decisions and pending actions keep their state. The upgrade never pauses work automatically. An older server cannot enforce a hold.

## What runs where

```
Server (Windows or Linux)
 ├─ Postgres 17 (Docker)          one database; one schema per tenant (ADR 0021)
 ├─ Trimtab (Node.js 24, service) API, MCP, console, background jobs, on 127.0.0.1:4100
 ├─ optional: n8n (Docker)        pipelines that propose to Trimtab (ADR 0024)
 └─ optional: reverse proxy       HTTPS for people on other machines
Elsewhere
 └─ the anchor file's disk/share  what exposes a rewritten audit log (ADR 0008)
```

Trimtab serves the built console. Its executor, watchers, breakers, callbacks and anchoring run in the same process. With the supervisor running, an administrator of the default tenant can use **Settings → System → Restart server**. Every start brings the database up to date ([ADR 0033](decisions/0033-one-process-that-restarts-itself.md)). A restart affects all tenants.

## 1. Prerequisites

- Node.js 24 or later, git, Docker (for Postgres; any Postgres 17 works too).
- An account for the service. On Windows this is usually the account that runs the pipeline, so that `claude`, `gh` and Docker are available to both.
- A place for audit anchors that is not the database's disk, e.g. a network share or a second disk.

## 2. Code and database

```powershell
git clone <trimtab repository> C:\Trimtab
cd C:\Trimtab
npm ci
npm run build
docker compose up -d --wait postgres
```

The compose file binds Postgres to `127.0.0.1`, starts it again with Docker after a reboot, and creates the user `trimtab` with the password `trimtab`. Change it before anything real is stored:

```powershell
docker compose exec postgres psql -U trimtab -c "ALTER USER trimtab PASSWORD '<new password>'"
```

and put the new password into `DATABASE_URL` below. The `trimtab_test` database it also creates is for the test suite and stays empty.

## 3. Configuration

Copy [.env.example](../.env.example) to `.env` (it is ignored by git) and set at least:

| Setting | Value |
|---|---|
| `DATABASE_URL` | `postgres://trimtab:<password>@localhost:5432/trimtab` |
| `TRIMTAB_POLICY_FILE` | The policy the installation starts with. After the first start the database holds the policy; the file only seeds it ([ADR 0018](decisions/0018-policy-versions-in-the-database.md)). |
| `TRIMTAB_ANCHOR_FILE` | A path on the other disk or share, e.g. `\\backup\trimtab\audit-anchors.jsonl`. |
| `TRIMTAB_PUBLIC_URL` | How people reach the console, for links in notification mails. |
| `TRIMTAB_SECURE_COOKIES` | `true` as soon as anyone reaches the console from another machine (always over HTTPS). |
| `TRIMTAB_SECRET_KEY` | Optional. Encrypts the passwords, tokens and API keys set on the console's **Setup** page ([ADR 0031](decisions/0031-configuration-in-the-console.md)); without it, the server creates `data/secret.key` on first start. Either way, keep a copy apart from the database backups: without it, the secrets set in the console can't be read. |
| `TRIMTAB_REQUIRE_SETTINGS_KEY` | Set to `on` after provisioning to stop on a missing settings key, including supervisor restarts. Defaults to `off` for source installations. The Windows ZIP enables this automatically. See [ADR 0050](decisions/0050-unattended-startup.md). |
| `TRIMTAB_PROJECT_ACCESS` | Optional JSON mapping tenants to named administrators and repository grants. Review existing work and the [pilot limits](pilot-runbook.md#configure-two-projects) before enabling. Restart to apply changes. Preserve this configuration separately for recovery. Once a repository has case history, losing its entry prevents startup. |

What the installation does can be set here or later in the console, on the **Setup** page, which goes over this file and applies when you press **Restart now** there:

- **Approvals by mail:** a mailbox Trimtab reads over IMAP and sends from over SMTP (`TRIMTAB_IMAP_*`, `TRIMTAB_SMTP_*`, `TRIMTAB_MAIL_FROM`). If requests don't arrive by mail, set `TRIMTAB_MAIL_CASES=off`: Trimtab then only takes the replies to its notifications.
- **An n8n pipeline:** `TRIMTAB_N8N_FILE` and the secrets it references ([pipeline.md](pipeline.md)).
- **Agents Trimtab starts itself:** install the programs (Claude Code, `npm install -g @openai/codex`, `npm install -g @google/gemini-cli`), list them in `TRIMTAB_RUNNER`, and enter each provider's API key on the **Setup** page ([ADR 0032](decisions/0032-one-way-to-give-runtimes-their-keys.md)); GitHub and the pipeline file as in the [Reference](reference.md#agent-runs).

Secrets go into `.env` or the service's environment, never into a file in a repository.

## 4. First start

```powershell
npm run trimtab -- policy check
npm start
```

The server creates its tables on the first start, and adds new ones on every later start.

Nobody can log in yet: the server writes a one-time setup code to `data/setup-code.txt` (`TRIMTAB_SETUP_CODE_FILE`) and says so in its log. Open the console, enter the code and create the first admin ([ADR 0030](decisions/0030-first-admin-in-the-console.md)); the file is deleted once that is done. Then register agents on the **Agents** page, or with `npm run trimtab -- agent add <id>`. Without the console, `npm run trimtab -- user add <id> --name "<name>" --role admin` does the same as the setup code.

The log lists what runs for real and what is simulated, e.g. `n8n: clickup.triage.reply, … through http://localhost:5678` and `Inbound mail: …, approval replies only`. Read it once after every configuration change: anything you expected to be real but find simulated is a missing setting. Stop with Ctrl+C, then install the service.

## 5. Run it as a service

**Windows** with [NSSM](https://nssm.cc) (the service runs as the account from step 1, so it finds Docker and the pipeline's tools):

```powershell
nssm install trimtab "C:\Program Files\nodejs\node.exe" "--env-file=.env apps/server/src/main.ts"
nssm set trimtab AppDirectory C:\Trimtab
nssm set trimtab AppStdout C:\Trimtab\data\trimtab.log
nssm set trimtab AppStderr C:\Trimtab\data\trimtab.log
nssm set trimtab AppRotateFiles 1
nssm set trimtab DependOnService com.docker.service
services.msc
```

Before the first start, open **trimtab → Properties → Log On** in Services. Choose **This account**, enter the service account from step 1 and its password, apply the change and start the service.

On a Windows source installation, run `restart-trimtab.bat` as administrator to rebuild the console and restart the service. Run `.\restart-trimtab.bat --check` to check the service and its local account without building, starting Docker or changing the service. This check cannot verify a saved password or a domain account.

Windows error 1069 indicates a service logon failure. Check **Event Viewer → Windows Logs → System** for Service Control Manager events 7038 or 7041. If the account is locked, wait for the lockout to expire or contact the Windows administrator before trying again. If the event identifies an incorrect password, enter the current account password in **Services → trimtab → Properties → Log On**. Keep passwords out of command history. See [Microsoft's event guide](https://learn.microsoft.com/en-us/troubleshoot/sql/database-engine/startup-shutdown/error-1069-service-cannot-start).

**Linux** with systemd:

```ini
# /etc/systemd/system/trimtab.service
[Unit]
Description=Trimtab
After=docker.service
Requires=docker.service

[Service]
User=trimtab
WorkingDirectory=/opt/trimtab
ExecStart=/usr/bin/node --env-file=.env apps/server/src/main.ts
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

On shutdown the server anchors the audit log once more, so stop it as a service, not by killing the process.

## 6. Reaching the console

Trimtab listens on `127.0.0.1` only. People on the server use `http://127.0.0.1:4100`. For a Windows source installation serving the built console there, open **distribution/Share Trimtab.cmd** and follow [Connect a Windows desktop](shared-setup.md#connect-a-windows-desktop). Use `node distribution/share.ts --check` for a read-only check.

For managed HTTPS, configure the existing proxy on the same host. A [Caddy](https://caddyserver.com) configuration can look like this.

```
trimtab.example.internal {
  reverse_proxy 127.0.0.1:4100
}
```

Then set `TRIMTAB_SECURE_COOKIES=true` and `TRIMTAB_PUBLIC_URL=https://trimtab.example.internal`. Keep the console off the open internet; for approvers on the road, a VPN (WireGuard, Tailscale) or deciding by mail reply is enough.

## 7. Backups and checks

Review [retention and export access](data-handling.md#retention-and-exports) before choosing a storage location. After a successful restore, use the separate [key rotation procedure](data-handling.md#rotate-the-settings-key) if needed. Keep the matching key for each backup generation.

Keep scheduled database backups and alert on failures. Run `npm run trimtab -- audit verify` for every tenant with `--tenant <id>`. That routine check can succeed with no anchor or a more recent unanchored tail. **The offline recovery commands require a matching anchor at the last entry in every tenant.** They also decrypt all saved settings. They never create new keys or anchors.

### Capture an offline backup

1. Pause ingress, stop the supervisor gracefully and disable automatic restarts. Leave Postgres running. Keep other maintenance clients off the database. Preserve the old build, dependency inventory and installation configuration.
2. Set `DATABASE_URL` explicitly for the source. Use the existing `TRIMTAB_SECRET_KEY` or `TRIMTAB_SECRET_KEY_FILE` (default `data/secret.key`) and `TRIMTAB_ANCHOR_FILE`. Save the matching key in a separate secret store and preserve a read-only copy of each tenant's anchor file on independent storage. For example, `anchors.jsonl` and `anchors.second.jsonl` belong together. Keep the latest independent history too.
3. Use the recovery CLI from the target build. The source must have a local Docker Postgres container with port 5432 published to the configured loopback port. Its database role must be able to dump the full database via a local socket inside the container. Use a new directory on a restricted, encrypted backup drive. The parent must exist.

```powershell
$container = docker compose ps -q postgres
if ($LASTEXITCODE -ne 0 -or !$container) { throw 'Check the source Postgres container' }
$backup = Join-Path 'D:\backup' ('trimtab-' + (Get-Date -Format yyyyMMdd-HHmmss))
npm run trimtab -- db backup "$backup" "$container"
if ($LASTEXITCODE -ne 0) { throw 'Backup failed. Keep the service stopped.' }
```

Keep `database.dump` and `manifest.enc` together. **The dump contains sensitive data and is unencrypted.** The encrypted manifest authenticates the dump checksum and expected evidence. Never put the key or anchor copies in this directory. Retain the successful JSON report with the build ID in a private operations record.

### Rehearse a restore

Supply the separately stored key and the matching external anchor files. Check that the selected backup accounts for the newest independently known entry for every tenant. If later anchors exist, preserve them and investigate the gap before any cutover. Never truncate the independent history or create new anchors to make a restored copy pass.

```powershell
npm run trimtab -- db rehearse "$backup"
if ($LASTEXITCODE -ne 0) { throw 'Recovery failed. Keep the service stopped.' }
```

This command requires the local `postgres:17-alpine` image. It ignores both database URLs and accepts no restore target. It authenticates the manifest and dump, restores in a new loopback-only container, checks the original data, applies migrations and repeats verification. It removes its temporary database and prints the elapsed milliseconds, applied migrations and verified sequence (`lastSeq`) for every tenant. It starts no Trimtab server, connectors or workers.

To reproduce the automated two-tenant exercise from a source checkout, use `npm ci` and `npm run test:recovery`. Git must have commit `7873b50` locally. The test uses tar and the same local Docker image. It creates its own databases, key and anchors and does not load `.env`.

### Verify the actual restore before restarting

Only an authorized operator selects a real restore target. Preserve the original installation. Restore a trusted archive into a **fresh, empty** database on an isolated server under the intended owner. For example, with local Postgres 17 tools and a preconfigured maintenance connection, the following restores a disposable copy. Keep it separate from the test suite's reset database.

```powershell
pg_restore --single-transaction --exit-on-error --no-owner --no-privileges --dbname=trimtab_restore_test "$backup\database.dump"
if ($LASTEXITCODE -ne 0) { throw 'Restore failed. Keep the service stopped.' }
```

Point `DATABASE_URL` at that restored database using the intended service role. Confirm its host, port and database name before migrating. Use the matching key and independent anchors. During an in-place upgrade, use the same commands on the stopped installation after a successful rehearsal.

```powershell
npm run db:migrate
if ($LASTEXITCODE -ne 0) { throw 'Migration failed. Keep the service stopped.' }
npm run trimtab -- db verify-recovery "$backup"
if ($LASTEXITCODE -ne 0) { throw 'Verification failed. Keep the service stopped.' }
```

The final check is read-only and refuses pending migrations. Compare the reported sequences, counts and checksum to the original report. On any failure preserve the original database and evidence and investigate offline. Before allowing effects, complete the [reconciliation checklist](pilot-runbook.md#recovery-rehearsal).

## 8. Updates

For upgrades through migration 048, stop the old service first. Retain the previous build and a restorable backup. Prepare the new build in a separate checkout and follow [Backups and checks](#7-backups-and-checks) before changing the source database. Keep different server versions from running against the same installation. A console built in a running server's checkout can become visible before its API has restarted.

Migration 047 retires chat IDs entered through contact preferences. Set up [signed ownership verification](reference.md#chat-ownership) and use the console until each approver verifies their own account. The optional [Docker staging connector](pilot-runbook.md#docker-staging) requires explicit installation settings and separate operator-provisioned resources.

Migration 046 adds the isolation requirement and PR revision to queued jobs. Drain the queue before changing mandatory isolation. Older jobs have no isolation evidence. If the deployment now requires isolation, requeue them after checking [runner readiness](pilot-runbook.md#isolated-jobs). Changing back also prevents existing isolated jobs from launching on the host.

Migration 045 preserves existing failed jobs and leaves historical action failures unclassified. Review them separately. Monitor `metrics.uncertain`, `failedNotices` and `failedArtifacts` in authenticated readiness. [Check an uncertain action](shared-setup.md#check-an-uncertain-action) before replacing it. The follow-up worker retries after 1, 2, 4 and 8 minutes. Five failures leave the job visible for operator attention.

Update custom decision clients to send the displayed action revision. Update reviewer role overrides and external agents to supply `planRevision` with `planActionId`, the reviewed commit on PR reviews and the exact base and head on merges. See [action revisions](decisions/0039-action-revisions.md) and [merge targets](decisions/0040-reviewed-merge-targets.md). Resolve pending work from the console after the upgrade. Reconcile interrupted remote effects against provider records before issuing a replacement.

```powershell
git pull
npm ci
npm run build
```

Start the service only after the offline checks and reconciliation succeed. Check the authenticated `GET /api/ready` response for each tenant. For routine configuration changes with a running supervisor, administrators can use **Restart now** in Settings. This restarts all tenants.

The log warns if the console build is missing or older than its sources: run `npm run build` and restart. Read the log's summary lines after the start, and the roadmap for what changed.

## 9. Kill switches when the console is down

The CLI flips the same switches as the console and works with the server stopped, since it talks to the database directly (recorded as `system:cli`):

```powershell
npm run trimtab -- halt --reason "<why>"        # nothing executes, no runs start
npm run trimtab -- agent pause <id> --reason "<why>"
npm run trimtab -- resume
```
