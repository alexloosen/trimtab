# Shared Trimtab setup

**Already have a server?** Keep it running. Use the company HTTPS link in your browser or follow [Connect a Windows desktop](#connect-a-windows-desktop) once. The desktop needs no Docker, Node.js, Caddy, public DNS name or third-party account. **Trimtab.cmd** sets up a separate server with its own database.

## Server owner

Skip this section if Trimtab already opens on the server.

1. Choose one Windows server and a dedicated account. Install Node.js 24 or newer and start Docker Desktop with Linux containers and Compose. Wait for the engine to finish starting. You can check with `docker info` and `docker compose version`. No compiler, npm install or checkout is needed.
2. Check the ZIP against its separately supplied SHA-256 digest. Extract once at a short, permanent local NTFS path. Open **Trimtab.cmd** as the server account. The launcher checks Docker and the local port before creating a project. It restricts the data directory to that account and SYSTEM, generates a database password and starts a private Postgres 17 container. The first run may download the image. Keep the window open.
3. On the server, open `http://127.0.0.1:4100` in Chrome. Read `data/setup-code.txt` locally to create the first administrator. The file is removed after setup. In **Users** give each colleague their own sign-in. An auditor reads history, an approver can decide, and an administrator also manages credentials and connections.
4. Back up the database and restricted data directory. Keep protected copies of the settings key and audit anchors separately. Preserve the installation file and original Docker volume name. The installation file contains the database password. Never send it to a desktop or paste it into a ticket.

## Connect a Windows desktop

Use this option for a small, trusted private network with both PCs on the same IPv4 subnet. All devices on that subnet can reach the sign-in page while sharing runs. Pairing lets the desktop check the server's identity. Each user still needs a Trimtab account. Use [Company HTTPS](#company-https) for a managed network, a sign-in gateway or separate services such as n8n.

1. **On the server** check that Trimtab opens locally and the first administrator exists. Open **Share Trimtab.cmd**. Select the Ethernet or Wi-Fi network shared with the desktop if prompted. If Windows reports Public, stop. Only for a trusted network, open **Settings → Network & internet → Ethernet or Wi-Fi → network properties**, select **Private** and retry. Leave guest and public networks alone.
2. Type `SHARE`. Type `ALLOW` and approve the Windows administrator prompt for the firewall rule, or `SKIP` if IT already provides access. The rule allows this Node executable on the selected address, TCP port 8443, from the local subnet on Private and Domain networks. Leave the sharing window open. Never forward a router port or expose HTTP port 4100 or the database.
3. **On the desktop** use only **Pair Trimtab.exe** from the verified ZIP or check the standalone file with `Get-FileHash '.\Pair Trimtab.exe'` against its separately supplied SHA-256 digest. This build is unsigned. Follow your organization's software policy. Run it and paste the single line containing the IP address and 32 characters from the trusted server screen. This verifies the server certificate. Never type a password or first-admin setup code into this tool.
4. Check the address, type `PAIR` and approve the Windows administrator prompt. This adds just that server certificate to **Trusted People** for all users on this PC. Record its thumbprint for removal. Open the printed HTTPS address in Chrome, for example `https://192.168.1.20:8443`. Stop on any certificate warning. Select the same project, sign in with your own account and bookmark Home.
5. For the first check, open a synthetic case on both computers. Compare the case ID and history. Use a separate auditor account to check read-only access. Closing the browser leaves the server running. Ctrl+C in the sharing window stops LAN access. After a server reboot, start Trimtab and then repeat **Share Trimtab.cmd** under the same Windows account. The desktop pairing lasts while the address and certificate stay the same.

**Troubleshooting.** On the server, `node share.ts --check` checks the running app and Windows network profile without opening a port. If the desktop cannot connect, check both PCs use the same subnet, the sharing window is open and the firewall rule matches the current Node path. Guest Wi-Fi may isolate devices. For a verification failure, compare the pairing line directly with the server and check both clocks. If access remains blocked, ask the administrator. Never bypass a browser warning.

## Renew desktop pairing

The certificate lasts one year. Windows protects its private key for the server account at `%LOCALAPPDATA%\Trimtab\LAN\<address>.bin`. Keep it on the server. An address or Windows account change can require new pairing. A stable LAN address avoids repeating this after DHCP changes.

To retire access, stop sharing and remove the matching **Trimtab-LAN-<address>** inbound rule in Windows Defender Firewall with Advanced Security. On each desktop, open `certlm.msc` as administrator and remove only the matching **Trimtab LAN <address>** certificate under **Trusted People → Certificates** after checking its thumbprint. To renew, stop sharing, retire the old trust, move the expired key file aside, restart sharing and pair each desktop again. Removing trust alone does not revoke a user's account. Disable the account in **Users** when appropriate.

## Company HTTPS

Give everyone one trusted browser address. IT manages DNS and TLS, routes the HTTPS endpoint to `127.0.0.1:4100` on the same server and supervises the proxy. Use the organization's identity gateway if required. Leave interactive LAN sharing off. No pairing utility is needed.

After initial setup, stop the supervisor and open **Configure address.cmd**. Enter the existing HTTPS address with a DNS name and no port or path. Restart **Trimtab.cmd**. This changes generated links and prepares `data/Caddyfile` for an optional Caddy proxy. It does not configure DNS, certificates or a proxy service. For an existing Caddy installation with certificate issuance configured, run `caddy run --config data/Caddyfile --adapter caddyfile` in the package folder. Keep the server and proxy supervised separately.

Older installations keep their saved hostname. To return to local links, use **Configure address.cmd** and enter `local`. Stop any previous proxy separately. Desktop pairing leaves generated links and workflow endpoints unchanged. Configure a reachable, trusted HTTPS address before connecting external services.

## Unattended startup

Finish first sign-in and verify the HTTPS address before enabling unattended startup. Stop the interactive supervisor with Ctrl+C. Configure one Task Scheduler task under the same service account with access to the same Docker engine. Use the actual installation paths for these example fields.

| Task field | Example |
| --- | --- |
| Program | `C:\Program Files\nodejs\node.exe` |
| Arguments | `"C:\Trimtab\start.ts" --service` |
| Start in | `C:\Trimtab` |
| Trigger | At system startup once the Docker engine is available to this account |
| Settings | Restart on failure, allow continuous operation and prevent overlapping instances |

Use the Node program directly so the scheduler sees the exit status. **Trimtab.cmd** waits for input on errors. Supervise the HTTPS proxy separately. A Docker engine that starts only at interactive login cannot support an unattended reboot.

**Test the task.** Start it once from Task Scheduler. Sign in over HTTPS. In Settings request a restart as the default project administrator. Confirm that the console returns to the same history and Audit shows one restart by that account. The supervisor handles this restart. A loss of the database connection ends the service with an error so the scheduler can retry. In an isolated rehearsal, reboot the host and verify access before anyone signs in to Windows.

| What failed | What to check |
| --- | --- |
| Docker engine unreachable or `dockerDesktopLinuxEngine` missing | On a desktop, stop server setup and use the shared link or pairing tool. On the server, start Docker Desktop, wait for the Linux engine and check the active Docker context for that account. The hostname does not control this connection. |
| Port 4100 already in use | Check whether Trimtab already opens on this server. Share that instance if so. |
| First setup was interrupted | If `data/setup-pending.json` exists, fix Docker access or the image pull and reopen **Trimtab.cmd** in the same folder. It resumes the same project. |
| The task cannot find `installation.json` or `secret.key` | Check the account, permissions, package path and backup. Restore the matching protected files. Never create a new key for an existing database. |
| Compose reports a missing external volume | Check that the account uses the original Docker engine. Recover the matching database from backup before starting. An empty volume with the same name cannot restore history. |
| The browser cannot connect | On the host, check `http://127.0.0.1:4100/api/health`. If that responds, check the proxy, DNS and TLS trust from the workstation. Health only confirms that the server answers. Check readiness and the audit chain after signing in. |

## Offline backup and upgrade

Pause workflow triggers, disable automatic restarts and stop Trimtab gracefully. Keep Postgres running. Preserve the old package, volume and restricted data directory. Extract the new ZIP at its permanent location and restore the data directory with its permissions for the same service account. From the new package folder run `node start.ts --verify` to prepare the workspace links and check dependencies without launching the server.

Use the service account's protected environment to supply `DATABASE_URL` for the existing installation. The standard package uses role `trimtab`, host `127.0.0.1`, port `55432`, database `trimtab` and the password from the restricted `data/installation.json`. Keep credentials out of commands and logs. Identify the running Postgres container with `docker ps` using the saved project name and port.

1. Run `node apps/server/src/cli.ts db backup <new-directory> <container-id>` on a restricted, encrypted backup drive. The dump contains sensitive data. Retain the report. Preserve the settings key and each tenant's complete anchor file separately from the dump.
2. Supply the recovered key through `TRIMTAB_SECRET_KEY_FILE` and the independent anchor copy through `TRIMTAB_ANCHOR_FILE`. If `TRIMTAB_SECRET_KEY` is set it takes precedence over the file. Run `node apps/server/src/cli.ts db rehearse <directory>`. This uses a temporary local Postgres 17 container and removes it. Check the reported sequences against the newest independent evidence.
3. Only after a successful rehearsal, confirm the original database and volume, then run `node apps/server/src/cli.ts db migrate` followed by `node apps/server/src/cli.ts db verify-recovery <directory>`. Stop on any error or unexplained difference. Preserve all originals and never replace missing anchors or keys.
4. Restore the normal service environment and writable anchor locations. Reconcile interrupted external work. Update the scheduler and proxy paths. Start with `--service` and check readiness, history, settings and audit verification before resuming workflows. Keep the original backup until verified. A fresh interactive setup in an empty folder creates a different installation.

**Chat links after upgrade.** Migration 047 retires any Slack or Teams ID that someone entered in a contact form. Use the console for decisions until each approver verifies their account. With a configured signing secret, open **Account → Chat approvals**, send the one-time command privately to the configured app, check for a reply and confirm the displayed sender in the same browser session within five minutes. Remove unexpected links immediately. Disabling an account also revokes links. Installations using the identity gateway or repository restrictions keep decisions in the console.

**Managing access.** Under **Users → Contact**, an administrator can remove an existing verified link. The user must verify a new one personally. With gateway sign-in enabled, the installation operator must map new tenant accounts to their provider identities. Password changes and resets belong with the identity provider.

**Optional staging.** The package grants no deployment access by default. Keep production credentials off this host. A separately enrolled Docker staging environment requires two operator-provisioned containers and a pinned CI reporter. Approval of a rollback restores the previous baseline only after an incident is linked. The source change stays merged.

## Optional repository restrictions

The n8n walkthrough uses a tenant with the default access rules. If the service owner sets TRIMTAB_PROJECT_ACCESS for a repository pilot, keep general n8n workflows in a separate tenant. Save the deployment configuration separately with your recovery instructions. A missing entry for a repository with case history stops the service at startup.

## Before connecting a service

Review **Settings → Integrations → Configure** and confirm the test destination before sending any credentials. The preview updates locally. Testing can use a saved password or token at the address you enter. Review each model endpoint and its retention terms before enabling an AI runtime. Agents may share instructions, case context, code and tool output with that provider.

Use synthetic input. Keep credentials out of cases, links, source code and configuration documents. Project restrictions block recognized sensitive proposals and screenshots and limit live output to status. Filtered messages, final results and diagnostics can still contain personal information. Audit history is permanent. Keep report downloads, postmortems, backups and logs in restricted storage and agree when to dispose of each copy.

## Workflow owner

Allow n8n to reach Trimtab over HTTPS. For approvals allow Trimtab back to the published n8n webhook over HTTPS. Use DNS names resolvable from the servers, including from containers. Each side must trust the other's certificate. Keep all workflow and provider credentials in the respective server credential stores.

1. In **Agents**, register a dedicated external reporter. Copy the once-only token to n8n as Header Auth named for this connection. The header is `Authorization` and its value is `Bearer ` followed by the token. Use a separate credential per reporter. Never include a real token in an export or a sample.
2. In **Settings → Workflows → New connection**, select that reporter. Use the example or paste two tab-separated spreadsheet rows, column names then synthetic values. Choose a stable business reference, title, optional public HTTPS link and up to eight safe fields. Inspect the preview. Save in Observe mode to try reporting first. A connection has its own case namespace. Reuse its ID across imports.
3. Download the delivery check. Use **Import from file** in n8n, select the reporting credential on its HTTP request and execute manually. Settings shows the time received. This does not open a case. If the check never arrives inspect the source execution. DNS errors and certificate errors require fixing the network or trust store. For 401 replace a rotated token in every HTTP node. For 403 check the assigned reporter and tenant. A missing business key stops before creating a case.
4. Download the n8n workflow. Select that Header Auth credential on each HTTP request. Save it before executing. Run the manual example twice, then change the number in **Example item**. Expect two cases. Replace the example and manual trigger with one business item per execution. Keep the node names referenced by other nodes. Place progress, wait and result reports at the corresponding transitions. Connect the error output of the observed step to **Report source error**. Use a separate reporting branch in Observe mode so an outage never repeats a business operation. HTTP outputs contain acknowledgements. Use the original item on the business branch.
5. Check last report and coverage. Coverage lists events received at least once, so exercise the error branch deliberately in a sandbox. Observe has no power to block the original workflow. A running source should confirm every 15 seconds. Use increasing sequences for added reports. Use an explicit wait for long inactive intervals. After 60 seconds without a running confirmation check the source. Never infer completion from lost contact.

## Add a governed test step

Keep the approval exercise isolated. Pause source triggers and finish all open observations. Use **Add approval** on the existing Observe connection to preserve the same case keys. The supplied executor writes an idempotent entry to Trimtab's test ledger. It cannot post an invoice to a finance system. No payment or production operation is configured.

1. Under **Settings → Integrations → n8n**, enter the HTTPS base URL and separate random signing secret and webhook header token. Under **Action types** choose **Add guided test ledger**. Enable and save. In n8n create a second Header Auth credential using `x-trimtab-token` and that header token. Keep the signing secret on the server. The standard webhook authenticates the header token.
2. In **Policy** give only the designated reporter permission for `workflow.write` in the isolated project. For the automatic path add a specific rule for that agent and action, T2 with an explicit Allow decision, ahead of broader rules. Review and activate through normal policy controls. Do not change tenant-wide tier defaults. A deny remains a deny. Existing budgets and stricter rules still apply.
3. Select **Add approval** on the existing connection, or **Require approval for one write** during initial setup. Pick the amount, a positive increasing integer revision and a stable reference. Use one currency, a threshold of 100 and a timeout of one minute for the exercise. Run the delivery check. Import the executor, choose the webhook header credential at **Receive signed request** and the reporter credential at **Record once by action ID**. Publish the executor on the isolated n8n server. Use one executor and reporter per test endpoint. Click **Test return path and enable**. A fresh challenge must return unchanged before any proposal. Check the production webhook path, credentials and HTTPS if this fails.
4. Import the governed workflow, set the reporter credential on the HTTP requests and remove any direct path to the selected write. Only the executor receives permission to record it. The wait loop reads by action ID every 15 seconds. A callback, missing response or timeout grants no rights. Test amount 100 with revision 1. Check one automatic entry. Submit 125 with revision 2 and approve in Inbox. Verify one new entry. Run the same revision again under a fresh execution ID. Expect a skip and no new action. Reject revision 3 and let revision 4 expire. Neither may write. Use Cases and Audit to compare the claim, evaluation, decision and receipt with the source.
5. For a missed response read the original action in Trimtab. Check both the source execution and the receipt before replacing anything. A failed attempt without a receipt can be closed under **Cases → Runs & Pipeline → Reconcile a stopped workflow** after the administrator stops the source, checks for effects and supplies evidence. Never confirm if uncertain. A corrected request requires a new revision.
6. To disconnect, pause triggers first. Decide or reject queued proposals, let executing work finish, and reconcile open runs. Keep the executor and credentials available until everything is settled. Use **Disconnect safely** in Settings. Then retire the source nodes and rotate dedicated credentials. Reconnect the same connection and repeat verification to preserve the original keys.

## Check an uncertain action

1. Pause the source of the request. Open **Cases → Actions & Undo**. Find **Provider outcome unconfirmed** and copy the attempt ID. The part before the final colon is the action ID. Compare the original target and request with the provider’s history. For mail look for the matching Message-ID. For a webhook check the receiving workflow and destination.
2. If a guided test write failed, use **Runs & Pipeline → Reconcile a stopped workflow**. Stop the source execution and check the test ledger. Confirmation requires an empty receipt check and the current run sequence. The original revision stays reserved.
3. For other connectors an administrator can choose whether the effect occurred and record where they checked. Leave the outcome open if there is any doubt. Keep credentials, private data and callback URLs out of this permanent note.
4. Check **Audit Timeline**. The failed attempt stays in history. Recording the outcome sends nothing and starts no automation. If the effect occurred, repair any missing downstream records separately. If it was absent, submit a fresh proposal only after verifying the previous worker stopped.

An undelivered approval or pull request notice and a missing artifact index have their own retries. Check **Audit** for `followup.failed` and `followup.recovered`. After five failures inspect the service and use the case directly. Never repeat the original action to repair a notification. A missed n8n resume requires the proposer to read the outcome by the original action ID.

## Handover check

Use synthetic data and a separate n8n host. Keep a private record of the ZIP digest, workstation and server roles, elapsed times, errors, assistance and results. Exclude credentials and participant names from shared evidence.

1. Have an administrator and an auditor on separate workstations open the same case. Compare the case ID and visible controls. Confirm that only the administrator can change the connection. Close both clients, report progress and reopen the case. Repeat after an unattended reboot.
2. With a stopped planner and a live worker on a test case, ask a participant to name the active agent, stage and last confirmation from the case header. Time from when the header is visible until the answer. Repeat at phone width. Record accuracy, whether they opened history and whether each answer took ten seconds or less.
3. Give a new operator the guide and a synthetic invoice workflow. Have them connect Observe from the separate n8n host, check two references, and diagnose a missing reference, a rotated token and a failed connection. Record any developer intervention.
4. Have a second operator repeat the approval exercise independently. Ask them to identify which step Trimtab can block and demonstrate a safe disconnect. Compare ledger receipts, decisions and duplicate attempts with the expected results above. Stop the rollout if the operator misidentifies the approval boundary or the target.
