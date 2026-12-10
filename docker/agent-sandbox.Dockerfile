# Reference container sandbox image for Trimtab coding/review agents (ADR 0036).
# Build with: docker build -f docker/agent-sandbox.Dockerfile -t trimtab-agent-sandbox:latest .
FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Non-root unprivileged user; container runs with --read-only, --cap-drop=ALL, no-new-privileges.
RUN useradd -m -u 10001 -s /bin/bash agent \
  && mkdir -p /workspace /tmp \
  && chown agent:agent /workspace

USER agent
WORKDIR /workspace
