# Hacking on Masafumi

Developer-oriented notes that don't belong in the user-facing README:
alternative ways to run the UI, and building on platforms the main
deployment doesn't target.

For the backend demo mode (`PODMAN_MOCK=1 cargo run` with the Vite dev
server), see "Demo / development without Podman" in README.md.

---

## Frontend-only mock mode (no Rust, no Podman)

The React app can run against an in-memory mock of the API
(`frontend/src/lib/mockApi.ts`): lifecycle buttons flip container state,
stats jitter, the console streams fake logs and answers commands like
`list`/`tps`, the file browser edits a tiny fake `/data`, and Compose
up/down/pull act on a fake `minecraft` stack (server + wormhole sidecar).

```sh
cd frontend
pnpm install
pnpm run dev:mock        # Vite dev server with the mock API
# or a static build you can host anywhere (no backend needed):
pnpm run build:mock      # outputs frontend/dist, serve with any static server
```

`?mock=1` also enables it at runtime in a normal build
(`http://localhost:5173/?mock=1`), and the header shows a
"Mock engine" badge while active. Set `VITE_MOCK=1` in the environment
if you prefer that to `--mode mock`.

## Building on Windows

Two supported routes:

1. **WSL2 (recommended — everything runs as on Linux):**

   ```powershell
   wsl --install        # once, then open the Ubuntu shell
   ```

   ```sh
   # inside WSL: install Rust (rustup) and Node 20+, then
   cargo build --release
   pnpm --dir frontend install --frozen-lockfile && pnpm --dir frontend build
   ./target/release/masafumi
   ```

   Podman itself runs via Podman Machine (also WSL2) or a Podman
   install inside the distro; Masafumi finds the rootless socket under
   `$XDG_RUNTIME_DIR/podman/podman.sock` as usual. If the socket lives
   in Podman Machine, point Masafumi at it explicitly, e.g.
   `OCI_SOCKET=/run/user/1000/podman/podman.sock ./target/release/masafumi`.

2. **Native Windows build + TCP endpoint:** `cargo build --release` and
   the pnpm commands above also work in PowerShell with the MSVC
   toolchain. Unix-socket auto-discovery finds nothing on Windows, so
   set the endpoint explicitly: run a Podman API listener reachable
   over TCP (see the `OCI_SOCKET=tcp://…` notes in `.env.example` —
   trusted LAN only, that port is unauthenticated root-equivalent),
   then `set OCI_SOCKET=tcp://<host>:<port>` before launching
   `target\release\masafumi.exe`. The Compose panel needs the Docker
   CLI (`docker` on PATH, `DOCKER_BIN` to override); without it,
   single-container management still works.

For UI-only work on Windows, `pnpm run dev:mock` needs nothing but Node.
