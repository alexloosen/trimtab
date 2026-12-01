# 0030. The first admin is created in the console with a setup code

Status: Accepted (extends 0004)
Date: 2026-12-01

## Context

A fresh installation had no way in except the CLI: `trimtab user add` printed the first admin's password. Everything after that happens in the console, so the first step was the only one that needed a terminal on the server, and it was easy to miss in the guide.

The console can't simply offer "create an admin" while nobody has an account: whoever reaches the server first would own it. The person creating the first admin has to prove they run the server.

## Decision

- While the default tenant has no users, the server writes a one-time **setup code** (32 random bytes) to a file only the server's account can read, `data/setup-code.txt` by default (`TRIMTAB_SETUP_CODE_FILE`), and says in its log where. The code itself never goes into the log, which may be collected elsewhere.
- The login page asks `GET /api/auth/first-admin` whether a first admin is needed and then offers a form: the setup code, a user id, a name and a password the person chooses. `POST /api/auth/first-admin` checks the code in constant time against the hash the server kept in memory, creates an admin and logs them in.
- The user is created only if the tenant still has no users, checked under a table lock, so two people racing can't both get in. Once someone has an account, the route is closed for good; the code is forgotten and its file deleted. The audit log records `user.created` by `system:setup`.
- Only the default tenant gets a setup code; other tenants get their first admin from an admin or the CLI, as before. `trimtab user add` stays for recovery.

## Consequences

- Installing Trimtab needs no terminal step beyond starting the server and reading one file.
- Restarting the server issues a new code; an old one stops working. Losing the file before using it only means a restart.
- Two public routes join health and login; both reveal no more than whether the installation is fresh.
