# vps-control-panel

Self-hosted control panel for a single Ubuntu VPS: central Postgres with GCS backups, per-project databases, nginx + TLS via Cloudflare, Docker Hub deploys, firewall, and resource monitoring.

[![CI](https://github.com/andrewallkin/vps-control-panel/actions/workflows/ci.yml/badge.svg)](https://github.com/andrewallkin/vps-control-panel/actions/workflows/ci.yml)
[![License: AGPL v3](https://img.shields.io/badge/License-AGPL_v3-blue.svg)](LICENSE)

![Dashboard](docs/screenshot.png)

## Features

- **Central Postgres** — one `postgres-central` container, with automatic backups to Google Cloud Storage
- **Per-project databases** — create, adopt, drop, and detach databases and roles; rotate and verify passwords
- **nginx + TLS via Cloudflare** — DNS-01 certificates with certbot, real client IPs from Cloudflare, automatic reload on renewal
- **Docker Hub deploys** — deploy and update projects from images
- **Firewall** — UFW locked down to SSH, HTTP, and HTTPS; Docker publishes to `127.0.0.1` only
- **Resource monitoring** — CPU, memory, disk, and swap at a glance
- **Audited agent API** — every mutating route is audited; long-running work returns a job you can poll or stream
- **Two-factor authentication** — TOTP authenticator plus optional WebAuthn passkeys (Face ID, Touch ID, security keys) for login, step-up, and password changes
- **SSH hardening** — optional one-prompt hardening (disable root login and password auth) during install

## Quick start

```bash
git clone https://github.com/andrewallkin/vps-control-panel.git
cd vps-control-panel
sudo ./install.sh
```

`install.sh` bootstraps a fresh Ubuntu 24.04 host (idempotent, safe to re-run): it installs Docker, nginx, certbot (Cloudflare DNS plugin), and UFW; adds swap; installs the agent; and starts the central Postgres stack. When it finishes it prints SSH tunnel instructions — open the tunnel, then visit `http://localhost:8080`.

### Requirements

- A VPS (or any machine) running Ubuntu 24.04 with root access
- A Cloudflare account and API token for DNS-01 certificates
- A Google Cloud service account for GCS backups

## Updating

```bash
sudo ./update.sh --pull
```

In-place upgrade for an existing install: pulls the latest code, snapshots the panel DB and central Postgres, and rebuilds the stack. Safe to re-run; omit `--pull` to re-apply the current checkout.

You can also trigger this from the panel: **Settings → Software update → Update now**. The panel shows the update log, survives the mid-update connection drop, and reconnects when the new version is up. The agent refuses to start an update while agent jobs are running. (One final SSH `sudo ./update.sh --pull` is needed to install the self-update feature itself; it also records the checkout path so the agent can find `update.sh` later.)

## How it works

```
browser ──ssh tunnel──▶ panel (API + UI, port 8080)
                          │
                          ▼  unix socket (/run/vpscp/agent.sock)
                       agent (root systemd service)
                          │
                          ▼
              host: postgres, nginx, ufw, docker, backups
```

- `agent/` — privileged host agent (root systemd service on a unix socket). Owns the host: databases, nginx, firewall, backups, monitoring.
- `panel/` — web UI and API. Talks to the agent over the unix socket; never touches the host directly.
- `stack/` — central Postgres (`postgres-central`) and the GCS backup container.
- `install.sh` / `update.sh` — bootstrap and in-place upgrade.

For moving an existing VPS workload onto a fresh panel install, see [docs/migration.md](docs/migration.md).

## Authentication & recovery

The panel protects login and sensitive operations (step-up) with password + a second factor:

- **TOTP authenticator** — configured during `install.sh` and always available as the fallback and SSH break-glass recovery factor (`vpscp_panel.cli reset-totp`).
- **Passkeys (WebAuthn)** — register one or more passkeys (Face ID, Touch ID, iCloud Keychain, or hardware security keys) from **Settings → Account → Passkeys** once the panel is served over HTTPS on its configured panel hostname. Passkey enrollment is browser-only and not available via the CLI. Changing the panel hostname invalidates existing passkeys (RP ID mismatch); sign in with your authenticator app and re-register them at the new hostname.

## How applications attach

Hosted applications are separate Git repositories cloned under the VPS. In production the panel treats each project’s default `docker-compose.yml` as an **image-mode** stack: prebuilt images from Docker Hub, not a local `docker compose build`.

- **Shared Postgres, no bundled database.** The compose file joins the external Docker network `postgres-net` and must not define its own Postgres service. The panel writes `POSTGRES_HOST=postgres-central` (and the matching `POSTGRES_*` credentials) into the project `.env` so services talk to the central `postgres-central` container on that network.
- **Loopback ports, panel TLS.** Service ports in compose bind to `127.0.0.1` via panel-allocated env vars (for example `${BACKEND_PORT}`). The panel’s nginx terminates HTTPS using Cloudflare DNS-01 certificates and proxies to those loopback ports; applications do not publish TLS on their own.
- **What a deploy does.** For each image deploy the agent pulls the latest app checkout, writes `DOCKER_IMAGE_*` tag values into `.env`, runs `docker compose pull`, optionally dumps the attached database, runs the project’s configured migration (`docker compose run --rm --no-deps <service> <command>`) **before** `docker compose up`, then probes the configured health URL on `http://127.0.0.1:<port>/…` until it succeeds. The panel also manages other locked `.env` keys (Postgres fields, route ports, image tags) so user edits cannot overwrite them.
- **Local and standalone Compose.** BudgetHQ, SplitEasy, health-tracker, and strava-automation-service each ship `docker-compose.dev.yml` for day-to-day development (bundled Postgres, live reload) and `docker-compose.standalone.yml` for running the product with its own Postgres and without this panel. The panel never uses those files—only each repo’s production `docker-compose.yml`.
- **Service names.** The panel runs migrations and health checks against compose service names declared in the project settings. BudgetHQ, SplitEasy, and health-tracker use `backend` and `frontend`. strava-automation-service uses `api`, `frontend`, and `mcp`.

Per-application migration commands and health paths live in each repository’s deployment docs; they are not duplicated here. No hostnames, allocated ports, or credentials belong in public documentation.

## Agent API

Mutating routes are audited; long-running work returns a `job_id` (poll or stream via `/v1/jobs`).

| Area      | Routes |
|-----------|--------|
| Jobs      | `/v1/jobs` — list, status, event stream |
| Update    | `/v1/update/start`, `/v1/update/status` — run `update.sh --pull` detached, tail its log |
| Database  | `/v1/db` — list, create, adopt, drop, detach; rotate/verify passwords; per-slug dumps |
| Restore   | `/v1/restore/uploads`, `/v1/restore/run` — chunked upload, status, restore from dump |
| Backup    | `/v1/backup/settings`, `/v1/backup/test`, `/v1/backup/run-now`, `/v1/backup/status` |

## Development

```bash
# agent
cd agent
uv sync
uv run pytest
uv run ruff format . && uv run ruff check .

# panel backend
cd panel/backend
uv run pytest

# panel frontend
cd panel/frontend
npm test
```

## License

Released under the [GNU AGPL v3.0](LICENSE).

- **Self-hosting, personal use, internal business use:** free, including commercial use.
- **Offering this panel as a hosted service (or redistributing it in a closed-source product):** AGPL requires you to release your source. If that doesn't work for you, a commercial license is available — open an issue or email the address on [my GitHub profile](https://github.com/andrewallkin).

As copyright holder I also license the code directly to customers under custom terms.
