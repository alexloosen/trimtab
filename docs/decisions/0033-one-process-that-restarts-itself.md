# 0033. One process that restarts itself

Status: Accepted (extends 0031)
Date: 2026-12-01

## Context

Settings changed in the console apply on restart (ADR 0031), and restarting meant a command line: as a service, `Restart-Service` in an administrator's PowerShell; otherwise stopping and starting `npm start`. Updating took four commands, one of them `db migrate`, which, if forgotten, left the server refusing to start. Postgres from the compose file did not come back after a reboot. `npm run dev` looked like the way to run Trimtab, but it is for working on Trimtab, and next to an installed service it serves the console from sources while the API is the service's. Each of these is a step an admin of a product should not need to know.

## Decision

- **`npm start` and the service run a small supervisor** (`apps/server/src/main.ts`), which runs the server (`server.ts`) as a child process. When the server exits with code 75, the supervisor starts it again; any other exit ends the supervisor with the same code, so crashes stay the service manager's business. The supervisor reads nothing itself; it gives the server Node's arguments again, so a restart also reads an edited `.env`.
- **Admins restart from the Setup page.** The server answers, stops as on a service stop (anchoring once more, interrupting running agents), and exits with 75; the console waits for a server with a new start time and reloads. The restart is recorded as `server.restart_requested` in the tenant of the admin who asked, with how many changes were waiting. It restarts the whole installation, every tenant: a few seconds of downtime, which tenant admins may cause. A server not started by the supervisor (`npm run dev`, tests) says so instead of offering the button.
- **The server migrates the database on start.** Migrations only add and run under an advisory lock, so this is safe for every start; `trimtab db migrate` stays for the CLI.
- **The log warns when the console build is missing or older than its sources**, the mistake behind "the console looks like before" after an update.
- **Postgres in the compose file restarts with Docker** (`restart: unless-stopped`).

## Consequences

- After installation, nothing needs a command line: configuration and restarts happen in the console. Updating is `git pull`, `npm ci`, `npm run build` and a restart from the console.
- There are two Node processes. The supervisor is a few dozen lines and has no dependencies; it is tested with a stand-in server.
- On Windows the supervisor can't send the server a signal; a service stop reaches it through the shared console instead, and both processes are stopped together because NSSM stops the process tree. If the server hasn't stopped after a minute, the supervisor kills it.
- Trimtab stays a web application served by one service, not a desktop program: approvers reach it from other machines, and a browser is all they need.
