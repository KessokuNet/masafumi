# Masafumi sidecar image: runs inside the very Compose stack it manages.
#
# The pnpm and Cargo stages use BuildKit cache mounts, so rebuilds on the
# staging host only redo work that changed (registry downloads and the
# incremental `target/` build are kept between image builds).
#
# The container talks to the host's Podman daemon over a mounted socket
# (Bollard) and drives the stack with the Docker Compose CLI plugin
# pointed at that same socket. The Compose project directory is mounted
# at its host path (see the service definition in the stack's
# compose.yml), so relative paths in the stack resolve identically.

FROM node:22-bookworm-slim AS frontend
WORKDIR /src/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml frontend/pnpm-workspace.yaml ./
RUN corepack enable
RUN --mount=type=cache,target=/root/.local/share/pnpm/store pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

FROM rust:1-bookworm AS builder
WORKDIR /src
COPY Cargo.toml Cargo.lock ./
COPY src ./src
RUN --mount=type=cache,target=/root/.cargo/registry \
    --mount=type=cache,target=/root/.cargo/git \
    --mount=type=cache,target=/src/target,sharing=locked \
    cargo build --release --locked \
    && cp target/release/masafumi /masafumi

FROM docker:27-cli AS docker-cli

FROM debian:bookworm-slim
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*
# Docker CLI + Compose plugin (static Go binaries from the official CLI image).
COPY --from=docker-cli /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-cli /usr/local/libexec/docker/cli-plugins/docker-compose \
    /usr/local/libexec/docker/cli-plugins/docker-compose
COPY --from=builder /masafumi /usr/local/bin/masafumi
COPY --from=frontend /src/frontend/dist /usr/local/share/masafumi/dist

ENV HOST=0.0.0.0 \
    PORT=8080 \
    STATIC_DIR=/usr/local/share/masafumi/dist
EXPOSE 8080
ENTRYPOINT ["/usr/local/bin/masafumi"]
