# 0036. Containerized agent sandbox

Status: Accepted (closes open design decision #2 in architecture.md; extends 0010, 0028)
Date: 2026-12-10

## Context

[ADR 0010](0010-agent-runner-and-run-tokens.md) ran agents directly on the host in per-case git worktrees with restricted CLI flags and a minimal environment. That was sufficient while agents only edited files and committed with git, but allowing coding and review roles (`implementer`, `reviewer`) to execute arbitrary repository commands (`npm test`, `npm run check`, builds) on the host risks escaping the worktree, leaking host files/credentials, leaving runaway processes behind, or reaching external networks.

## Decision

- **Optional per-role & tenant Docker isolation (`sandbox: container | host`):**
  - Roles may declare `sandbox: container` (or `host`) and an optional `sandboxImage` in their YAML front matter; otherwise workspace roles inherit `TRIMTAB_SANDBOX_ENABLED` (`on` / `off`, default `off` so host setups without Docker keep working unchanged).
  - `TRIMTAB_SANDBOX_DOCKER` is installation-only (non-default tenants cannot override the host Docker binary). CPU (`TRIMTAB_SANDBOX_CPUS`, default `2`), memory (`TRIMTAB_SANDBOX_MEMORY`, default `2g`), PID limit (`TRIMTAB_SANDBOX_PIDS`, default `256`), image (`TRIMTAB_SANDBOX_IMAGE`), and Docker network (`TRIMTAB_SANDBOX_NETWORK`) are configurable per tenant.
- **Hardened `docker run` wrapper (`apps/server/src/runner/container-sandbox.ts`):**
  - Ephemeral (`--rm --init`), non-privileged (`--cap-drop=ALL --security-opt=no-new-privileges:true`), read-only root filesystem (`--read-only --tmpfs /tmp:rw,nosuid,size=512m`), and strict CPU/memory/PID caps.
  - Mounts **only** the case's worktree at `/workspace` (`:rw` for write roles, `:ro` for read-only roles) plus its specific worktree `.git` common directory when needed for git commits/diffs.
  - Forwards only allowlisted environment variable **names** (`-e NAME` without `=value`), reading values from the spawned process environment so run tokens and LLM API keys never appear in `docker run` argv or process lists.
  - Rewrites loopback MCP URLs (`127.0.0.1` / `localhost`) to `host.docker.internal` (configurable via `TRIMTAB_SANDBOX_MCP_HOST`) with `--add-host=...:host-gateway` so the container reaches Trimtab's MCP gateway even on an internal Docker network without public internet access.
  - Hooks the run's `AbortSignal` to `docker rm -f trimtab-run-<id>` so cancellation and timeouts guarantee zero leaked containers.
- **Auditability:** Every run records `sandbox_mode` (`host` or `container`, migration 027) on `agent_runs` and in the `agent.run_requested` audit entry, and the Console labels container-sandboxed runs explicitly.
- **Reference image:** `docker/agent-sandbox.Dockerfile` provides a minimal non-root Node 24 + git base image teams can extend with their runtime CLI and project toolchain.

## Consequences

- Teams can safely let `implementer` and `reviewer` run builds, linters, typechecks, and test suites inside isolated containers while keeping all external effects gated through Trimtab's MCP server.
- Because the sandbox wraps `AgentLauncher` execution across Claude Code, Codex CLI, and Gemini CLI, every runtime gets identical OS-level containment.
