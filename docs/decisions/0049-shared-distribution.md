# 0049. Distribute the shared server as a Windows ZIP

Accepted, 2026-12-13. [0058](0058-lan-pairing.md) replaces the mandatory hostname prompt and adds an optional LAN listener.

## Context

A team needs one shared case history. Installing a checkout, a toolchain or a local database on every workstation would fragment ownership. The first server target is Windows.

## Decision

A maintainer builds the web console and copies an allowlist of runtime inputs into a clean ZIP with the installed production dependencies from the lockfile. Full source checkouts, local configuration, tenant files, data and build tools stay out. Node runs the server's erasable TypeScript directly. The first launch recreates local workspace junctions because the archive cannot reliably preserve them.

An operator installs the Node runtime, Docker Compose and an HTTPS proxy on the server. The launcher asks for a DNS name and generates the database credential, restricted installation directory, Compose configuration and Caddyfile. Only the HTTPS proxy accepts remote connections. The service uses secure session cookies. Workstations use the browser and optionally install the web manifest. Server-side jobs continue independently of browsers.

## Consequences

Windows, NTFS and a working HTTPS endpoint are prerequisites for this distribution. Packaging is a release task. Do not commit generated ZIPs. Retain the protected installation data, the database volume and backups across upgrades. The automated test boots the unpacked server over loopback against disposable Postgres. DNS, certificate issuance and an unattended host restart require checks in the target environment.
