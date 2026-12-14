# 0058. Start locally and pair Windows desktops on a trusted LAN

Accepted, 2026-12-14. Amends [0049](0049-shared-distribution.md) and [0050](0050-unattended-startup.md).

## Context

A second PC needs the running server's history. Running the installer again starts a separate database. A hostname prompt hid this distinction and made a missing Docker engine look like a DNS failure. A small private network can also lack a trusted HTTPS endpoint.

## Decision

Start on loopback. Check the Linux engine, Compose and local application port before creating a project. Preserve installed and pending projects. Only the optional address tool changes a saved hostname. A managed HTTPS proxy remains the path for unattended sharing, identity gateways and external services.

On Windows the operator can explicitly start a [LAN listener](../../distribution/share.ts) after local first sign-in. It requires a Private or Domain profile and binds one private IPv4 address on port 8443. A separately approved firewall rule is limited to that address, port, Node executable, local subnet and those profiles. The listener checks the subnet and HTTP host, discards proxy and identity headers, requires secure session cookies and has a single loopback upstream. It cannot change the URL used in workflow exports.

The server creates a one-year, non-CA TLS certificate for the selected IP and protects the key with Windows DPAPI for that account. The [desktop tool](../../distribution/PairDesktop.cs) compares the presented certificate to the first 128 bits of its SHA-256 digest copied directly from the server. It checks the IP, validity period and server-only certificate profile. After explicit confirmation and administrator approval it adds that public certificate to the local machine's Trusted People store, which [Chrome checks for TLS over TCP](https://chromium.googlesource.com/chromium/src/+/main/net/data/ssl/chrome_root_store/faq.md). The tool builds with the Windows .NET Framework compiler and needs no desktop Node runtime.

## Consequences

The pairing line authenticates the server. Anyone on the selected subnet can reach the sign-in page. Authorization still comes from the authenticated Trimtab user or agent. The operator must trust the distribution and obtain the pairing line independently of the connection being verified. Never ask a user to bypass a browser or Windows warning.

Use the [interactive procedure](../shared-setup.md#connect-a-windows-desktop) for a limited number of trusted desktops. Reopen sharing after a reboot and renew pairing when the address or certificate changes. Desktop trust applies to all local users and survives closing the tool. A managed installation should provide one stable browser URL, automated certificate renewal and a supervised proxy. Signing and distributing release binaries remains a release responsibility.

The [tests](../../distribution/lan.test.ts) exercise the desktop verifier in check-only mode. The [handover rehearsal](../../distribution/handover.integration.ts) uses loopback and a temporary certificate. Firewall approval, machine trust, browser acceptance and a real second PC remain field checks.
