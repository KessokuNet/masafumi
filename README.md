# Masafumi

Web manager for an `itzg/minecraft-server` container: live console,
lifecycle controls, Compose stack management, and a file editor for
the server data directory. It talks to your container engine — Docker or Podman — over its
socket API, and drives the stack with the Docker Compose CLI pointed
at the same endpoint.

## Quick start (sidecar in your Compose stack)

Add Masafumi as a service in the same `compose.yml` as your server:

```yaml
services:
  masafumi:
    build: /path/to/masafumi          # a checkout of this repo
    restart: unless-stopped
    labels:
      masafumi.role: sidecar
    environment:
      HOST: "0.0.0.0"
      PORT: "8080"
      OCI_SOCKET: /run/podman/podman.sock   # or /var/run/docker.sock for Docker
      COMPOSE_DIR: /path/to/minecraft  # must match the mount below
      COMPOSE_PROJECT_NAME: minecraft
      MC_SERVICE: mc
    volumes:
      - /run/podman/podman.sock:/run/podman/podman.sock   # engine socket, same path in-container
      - /path/to/minecraft:/path/to/minecraft
    ports:
      - "127.0.0.1:18080:8080"
```

```sh
docker compose up -d --build masafumi
```

Open http://localhost:18080 (add `ssh -L 18080:127.0.0.1:18080 <host>`
if Masafumi runs on another machine).

The socket mount gives Masafumi full control of the host's containers
— that's the point, but keep the port on loopback or behind your own
authenticated proxy.

## Run on the host instead

```sh
corepack enable   # once — provides the pinned pnpm
pnpm --dir frontend install --frozen-lockfile && pnpm --dir frontend build
cargo build --release

OCI_SOCKET=/run/podman/podman.sock \
COMPOSE_DIR=/path/to/minecraft \
./target/release/masafumi
```

## Configuration

All values optional; see `.env.example`. The essentials:

| Variable | Meaning |
|---|---|
| `OCI_SOCKET` | Engine socket path (Podman or Docker; `PODMAN_SOCKET`/`DOCKER_SOCKET` accepted as aliases), or `tcp://host:port` |
| `COMPOSE_DIR` | Directory holding your `compose.yml` |
| `COMPOSE_PROJECT_NAME` | Defaults to the directory name |
| `MC_SERVICE` | Compose service that is the server (default `mc`) |
| `MC_CONTAINER` | Container name/ID override (outside Compose) |
| `HOST` / `PORT` | Bind address/port (default `127.0.0.1:8080`) |

Masafumi points Compose at the same resolved engine endpoint
(socket or `tcp://…`), so both always talk to the same engine.

## Marking server and sidecar services (optional)

```yaml
services:
  mc:
    labels:
      masafumi.role: server
  tunnel:
    labels:
      masafumi.role: sidecar
```

Without labels, the `MC_SERVICE` service is treated as the server.

## Using it

- **Panel** — live console (type commands at the `>` prompt), server
  start/stop/restart/kill, properties, Compose stack actions
  (**Up** / **Pull** / **Restart** / **Down**; Down keeps volumes and
  the data directory), and all containers on the host.
- **Files** — browse and edit the server container's `/data` in a
  Monaco editor (`Ctrl+S` save, `Ctrl+E` back to the list). Drag files
  onto folders to move them.

## Development

```sh
PODMAN_MOCK=1 cargo run                  # fake stack, no Podman needed
pnpm --dir frontend dev            # UI on :5173, proxies /api
cargo test
pnpm --dir frontend build          # production UI bundle
```

Requires **Docker or Podman**, plus the Docker Compose CLI
plugin. To build from source: Rust and Node.

## AI disclosure

This project is partially AI-assisted, by various models including Muse Ember and Gemini 4.

Code is reviewed and edited by humans, and the authors take full responsibility for its correctness and security. Contributions assisted by AI are reviewed and considered on the same basis as any other human contribution,
and authors claim full responsibility for patches they submit, regardless of whether AI was used in their creation.